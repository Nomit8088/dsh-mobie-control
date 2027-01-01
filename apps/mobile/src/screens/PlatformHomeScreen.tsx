import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode, type RefObject } from "react";
import { AppState, Image, Keyboard, Pressable, RefreshControl, ScrollView, StyleSheet, Text, type TextInput, View } from "react-native";
import { CAP_NAS, type ArchivedFilter, type ForgeListFilter, type PlatformInstance } from "@dsh-mobile/protocol";
import type { ForgeReviewState } from "../store/forge-review.ts";
import whaleMark from "../../assets/brand/whale-maid.png";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type {
  PlatformBusinessConnectResult,
  PlatformBusinessStore,
  PlatformHostOverview,
} from "../store/platform-business.ts";
import type { HomeTask, TaskBucket } from "../store/home-tasks.ts";
import { pendingOpenMessages } from "../store/notification-navigation.ts";
import { useHomeTasks } from "../ui/hooks/useHomeTasks.ts";
import type { NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import type { PlatformRecentSessions } from "../store/platform-recent.ts";
import type { DualHomeMode } from "../store/bot-home-prefs.ts";
import type { BotStore, BotStoreSnapshot } from "../store/bot-store.ts";
import { EMPTY_BOT_GROUPS, type BotGroupTarget } from "../store/bot-group-store.ts";
import { showsAccountLibraryEntry, type BotAccountLibraryStore } from "../store/bot-account-library.ts";
import { computerPresence, computerPresentation, emptyComputers, hostAccessDenied, noComputersSubscription, type ComputerIconKey, type PlatformComputers } from "../store/platform-computers.ts";
import {
  DEFAULT_NOTIFICATION_PREFS,
  hostTargetKey,
  type MutedTargetRule,
  type NotificationPrefsStore,
  type UnreadEntry,
} from "../store/notification-prefs.ts";
import type { SessionRecoveryStatus } from "./PlatformCachedChatScreen.tsx";
import { requestAvatarMotion, type AvatarMotionRequest } from "../ui/brand/avatar-motion.ts";
import { sessionAvatarRing } from "../ui/brand/session-avatar-status.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { WhaleModeSwitcher } from "../ui/brand/WhaleModeSwitcher.tsx";
import { BotHomeSection, resolveDisplayBots } from "../ui/codex/BotHomeSection.tsx";
import { BotHomeToolbar } from "../ui/codex/BotHomeToolbar.tsx";
import { botCreateOptions, homeCreateButtonLabel, showsHomeCreateButton } from "../ui/codex/bot-create-view.ts";
import { CachedHomeSessions } from "../ui/codex/CachedHomeSessions.tsx";
import { ComputerIcon } from "../ui/codex/ComputerIcon.tsx";
import { GlobalInboxSheet } from "../ui/codex/GlobalInboxSheet.tsx";
import { HomeTaskSummary } from "../ui/codex/HomeTaskSummary.tsx";
import { HomeEmpty, HomeLoading, HomeSurface } from "../ui/codex/HomeFeedback.tsx";
import { IndeterminateBar, useHaptics } from "../ui/codex/Motion.tsx";
import { PlatformBusinessPanel, type WorkbenchListReader } from "../ui/codex/PlatformBusinessPanel.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountControls.tsx";
import { ActionButton, Hint, ListRow, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, SheetRow } from "../ui/codex/Sheet.tsx";
import { WorkbenchBotsSection } from "../ui/codex/WorkbenchBotsSection.tsx";
import { ChevronDownIcon, ChevronRightIcon, DotIcon, FileIcon, GearIcon, LockIcon, MenuIcon, OfflineIcon, PlusIcon, PowerIcon, QuestionCircleIcon, RefreshIcon, SearchIcon, SidebarIcon, SlidersIcon, SparkIcon, SyncIcon, ThinkIcon } from "../ui/codex/icons.tsx";
import { failureLabel, foregroundConnectRetryMs, foregroundFailureDelay, homeConnectionLabel, instanceAvailability, networkRetryCanWake } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useBotHomePrefs } from "../ui/hooks/useBotHomePrefs.ts";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { AppConnectionsModal } from "./AppConnectionsScreen.tsx";
import { TaskListScreen } from "./TaskListScreen.tsx";

interface HomeStateProps {
  visible: boolean;
  taskList?: { visible: boolean; initialTab?: TaskBucket; initialItemKey?: string; onBack(): void };
  maintainConnection: boolean;
  recoveryHostId: string | null;
  retryRecovery: number;
  onConnectionStatus: (status: SessionRecoveryStatus) => void;
  onOpenCachedSession: (hostId: string, sessionId: string) => void;
  onNewSession: (target: NewSessionDraftTarget) => void;
}

export function PlatformHomeScreen(props: HomeStateProps) {
  const { platformAccount, platformBusiness, platformOverlay, platformRecent, platformComputers, workbenchAvailability, botStore,
    botAccountLibrary, settingsStore, notificationPrefs } = useAppStore(state => state.deps);
  const session = platformAccount?.getAuthorizedSession();
  const hasWorkbench = useSyncExternalStore(workbenchAvailability?.subscribe ?? noSubscription, workbenchAvailability?.getSnapshot ?? (() => false));
  const colors = useCodexColors();
  if (!platformAccount || !session) return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: "center", padding: metrics.space.xl }}>
    <Hint>平台账号不可用</Hint>
  </View>;
  return <Home key={session.loginSessionId} {...props} client={platformAccount} accountId={session.accountId}
    platformOrigin={session.platformOrigin} settingsStore={settingsStore}
    loginSessionId={session.loginSessionId} business={platformBusiness} overlay={platformOverlay} recent={platformRecent}
    directory={platformComputers} botStore={botStore} accountLibrary={botAccountLibrary}
    notificationPrefs={notificationPrefs} hasWorkbench={hasWorkbench} />;
}

export function resolveUnreadBadge(
  entry: Pick<UnreadEntry, "count"> | undefined,
  muted: boolean,
): { readonly count: number; readonly label: string; readonly muted: boolean } | null {
  if (!entry || entry.count <= 0) return null;
  return {
    count: entry.count,
    label: entry.count > 99 ? "99+" : String(entry.count),
    muted,
  };
}

type RecentSnapshot = ReturnType<PlatformRecentSessions["getSnapshot"]>;
type RecentHost = RecentSnapshot["hosts"][number];
type Computer = { hostId: string; title: string; iconKey: ComputerIconKey; instance?: PlatformInstance; cached?: RecentHost };

const noSubscription = () => () => {};
const unknownNetwork = () => "unknown" as const;
const noBotSnapshot = (): BotStoreSnapshot | null => null;
const noGroupSnapshot = () => EMPTY_BOT_GROUPS;
const emptyRecent: RecentSnapshot = { preferredHostId: null, autoConnectSuppressed: false, hosts: [] };
const noRecent = () => emptyRecent;
const emptyNotificationPrefs = () => DEFAULT_NOTIFICATION_PREFS;
const emptyForgeSnapshot: ForgeReviewState = {
  scopeKey: null,
  eligible: false,
  loadState: "idle",
  items: [],
  counts: { all: 0, mergeable: 0, authored: 0, involved: 0 },
  hosts: [],
  fetchedAt: null,
  partial: false,
  error: null,
  bindingsBySession: new Map(),
};
const noForgeSnapshot = () => emptyForgeSnapshot;


function Home({ visible, taskList, maintainConnection, recoveryHostId, retryRecovery, onConnectionStatus, onOpenCachedSession,
  client, accountId, platformOrigin, settingsStore, loginSessionId, business, overlay, recent, directory, botStore, accountLibrary,
  notificationPrefs, hasWorkbench, onNewSession }: HomeStateProps & {
  client: PlatformAccountClient;
  accountId: string;
  platformOrigin: string;
  settingsStore: KeyValueStore | undefined;
  loginSessionId: string;
  business: PlatformBusinessStore | undefined;
  overlay: PlatformOverlay | undefined;
  recent: PlatformRecentSessions | undefined;
  directory: PlatformComputers | undefined;
  botStore: BotStore | undefined;
  accountLibrary: BotAccountLibraryStore | undefined;
  notificationPrefs: NotificationPrefsStore | undefined;
  hasWorkbench: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const frame = useLayoutFrame();
  const { resolvedScheme } = useTheme();
  const haptic = useHaptics();
  const searchBridge = useRef<(() => void) | undefined>(undefined);
  const botSearch = useRef<ComponentRef<typeof TextInput>>(null);
  const [searchAvailable, setSearchAvailable] = useState(false);
  const onSearchAvailable = useCallback((available: boolean) => {
    setSearchAvailable((current) => current === available ? current : available);
  }, []);
  const navigate = useAppStore(state => state.navigate);
  const openConnections = useAppStore(state => state.deps.openConnections);
  const showToast = useAppStore(state => state.showToast);
  const phase = useOverlayState(overlay);
  const botState = useSyncExternalStore(botStore?.subscribe ?? noSubscription, botStore?.getSnapshot ?? noBotSnapshot);
  const groupController = botStore?.groups;
  const groups = useSyncExternalStore(groupController?.subscribe ?? noSubscription, groupController?.getSnapshot ?? noGroupSnapshot);
  const notifPrefs = useSyncExternalStore(
    notificationPrefs?.subscribe ?? noSubscription,
    notificationPrefs?.getSnapshot ?? emptyNotificationPrefs,
  );
  const hostUnreadBadge = (hostId: string) => {
    const key = hostTargetKey(hostId);
    return resolveUnreadBadge(notifPrefs.unread[key], notifPrefs.mutedTargets[key]?.muted === true);
  };
  const { store: botPrefsStore, prefs: botPrefs } = useBotHomePrefs(settingsStore, { platformOrigin, accountId });
  const personal = botState?.personal;
  const createOptions = botCreateOptions(personal, groups);
  const showCreate = Boolean(botStore) && showsHomeCreateButton(createOptions);
  const hasBotSurface = Boolean(botStore && (showCreate || groups.sharedGroups.length || groups.groups.length || resolveDisplayBots(botState).length));
  const canSwitchMode = hasWorkbench && hasBotSurface;
  const [modeGreeting, setModeGreeting] = useState<{ mode: DualHomeMode; request: AvatarMotionRequest }>();
  const mode = modeGreeting?.mode ?? botPrefs.homeMode;
  const showBotHome = Boolean(botStore) && (!hasWorkbench || (canSwitchMode && mode === "bots"));
  const workbenchVisible = visible && !showBotHome;
  const connectedScope = useSyncExternalStore(business?.subscribe ?? noSubscription, () => business?.getSnapshot().active ?? null);
  const active = connectedScope?.accountId === accountId ? connectedScope : null;
  const listReaders = useRef(new Map<string, WorkbenchListReader>()).current;
  const outbox = useAppStore(state => state.deps.platformOutbox);
  useSyncExternalStore(outbox?.subscribe ?? noSubscription, () => workbenchVisible ? outbox?.getSnapshot().revision : undefined);
  const nasAvailable = useSyncExternalStore(business?.subscribe ?? noSubscription,
    () => business?.getSnapshot().caps.includes(CAP_NAS) === true);
  const forgeState = useSyncExternalStore(
    business?.forgeReview?.subscribe ?? noSubscription,
    business?.forgeReview?.getSnapshot ?? noForgeSnapshot,
  );
  const { preferredHostId, autoConnectSuppressed, hosts } = useSyncExternalStore(recent?.subscribe ?? noSubscription, recent?.getSnapshot ?? noRecent);
  const [appState, setAppState] = useState(AppState.currentState);
  const foreground = maintainConnection && appState === "active";
  const network = useSyncExternalStore(business?.defaultNetwork?.subscribe ?? noSubscription,
    business?.defaultNetwork?.getSnapshot ?? unknownNetwork);
  const phoneOffline = network === "offline";
  useEffect(() => {
    if (workbenchVisible && foreground && !phoneOffline && forgeState.eligible) {
      business?.forgeReview?.ensureLoaded();
    }
  }, [business, foreground, forgeState.eligible, phoneOffline, workbenchVisible]);
  const keepConnected = useRef(maintainConnection);
  keepConnected.current = maintainConnection;
  const ready = phase === "ready";
  const displayName = useSyncExternalStore(client.subscribeAccountProfile, client.getAccountDisplayName);
  const instances = useSyncExternalStore(directory?.subscribe ?? noComputersSubscription, directory?.getSnapshot ?? emptyComputers);
  const listing = instances.refreshing;
  const [selection, setSelection] = useState<{ hostId: string; reconnect: boolean; retryDenied?: boolean } | null>(null);
  const [forcedHost, setForcedHost] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [retry, setRetry] = useState<{ hostId: string; attempts: number; nextAt: number | null; refreshing: boolean; networkRetry: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const dial = useRef<{ hostId: string; controller: AbortController } | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [botQuery, setBotQuery] = useState("");
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [computerPicker, setComputerPicker] = useState(false);
  const [computerRailOpen, setComputerRailOpen] = useState(true);
  const [center, setCenter] = useState<{ bucket?: TaskBucket; itemKey?: string }>();
  const [inboxOpening, setInboxOpening] = useState<string | null>(null);
  const opening = useRef<string | null>(null);
  const returnTo = useRef<{ hostId: string; bindingId: string; revision: string; registrationId: string;
    workspaceId: string | null; archivedFilter: ArchivedFilter } | null>(null);
  const [organize, setOrganize] = useState(false);
  const botList = useRef<ComponentRef<typeof ScrollView>>(null);
  const botOffset = useRef(0);
  const restoreBotOffset = useRef<number | null>(null);
  const computerOffset = useRef(0);
  const computerColumnOffset = useRef(0);

  const cancelDial = useCallback(() => {
    dial.current?.controller.abort();
    dial.current = null;
    setConnectingId(null);
  }, []);
  const isCurrentHome = useCallback(() => keepConnected.current && AppState.currentState === "active"
    && client.getAuthorizedSession()?.loginSessionId === loginSessionId, [client, loginSessionId]);

  useEffect(() => {
    const app = AppState.addEventListener("change", (next) => {
      if (next !== "active") {
        cancelDial();
      }
      setAppState(next);
    });
    return () => app.remove();
  }, [cancelDial]);

  const admissionBlocked = phase === "blocked" || phase === "unregistered" || phase === "pending";
  useEffect(() => {
    if (!foreground || admissionBlocked) cancelDial();
  }, [admissionBlocked, cancelDial, foreground]);
  useEffect(() => () => { dial.current?.controller.abort(); dial.current = null; }, []);

  useEffect(() => {
    if (active === null) return;
    setSelection({ hostId: active.hostId, reconnect: true });
    const timer = setTimeout(() => {
      if (business?.getSnapshot().active === active) setRetry(previous => previous?.hostId === active.hostId ? null : previous);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [active, business]);

  const available = instances.rows?.filter(instance => instanceAvailability(instance, accountId).connect);
  const firstHostId = !instances.failure && available?.length === 1 ? available[0]?.hostId : undefined;
  const previousHostId = !instances.failure && hosts.length === 0 ? client.getScope()?.hostId : undefined;
  const migratedHostId = available?.find(instance => instance.hostId === previousHostId)?.hostId;
  const targetHostId = recoveryHostId ?? (selection ? (selection.reconnect ? selection.hostId : null)
    : preferredHostId ?? (autoConnectSuppressed ? null : migratedHostId ?? firstHostId ?? null));
  const targetInstance = instances.rows?.find(instance => instance.hostId === targetHostId);
  const targetCache = hosts.find(host => host.hostId === targetHostId);
  const targetCanConnect = targetInstance ? instanceAvailability(targetInstance, accountId).connect : instances.rows === null && Boolean(targetCache);
  const targetOriginalName = targetInstance?.displayName || targetCache?.displayName || targetHostId;
  const retryDenied = selection?.hostId === targetHostId && selection.retryDenied;
  const targetDenied = targetHostId !== null && instances.denied.has(targetHostId) && !retryDenied;
  const targetPresence = targetHostId ? computerPresence(instances, targetHostId) : "unknown";
  const forceDial = targetHostId !== null && forcedHost === targetHostId;
  const targetRetry = retry?.hostId === targetHostId ? retry : null;
  const lastPresence = useRef({ hostId: targetHostId, value: targetPresence });
  const lastNetwork = useRef(network);
  const handledRecovery = useRef(0);

  useEffect(() => {
    const previous = lastPresence.current;
    lastPresence.current = { hostId: targetHostId, value: targetPresence };
    const restored = lastNetwork.current === "offline" && network === "online";
    lastNetwork.current = network;
    if (restored || (targetPresence === "online" && previous.hostId === targetHostId && previous.value === "offline")) {
      setRetry(value => value?.hostId === targetHostId && value.networkRetry ? null : value);
    }
  }, [targetHostId, targetPresence, network]);

  useEffect(() => {
    if (handledRecovery.current === retryRecovery) return;
    handledRecovery.current = retryRecovery;
    if (!retryRecovery || !recoveryHostId) return;
    setRetry(null);
    setNotice("");
    if (!dial.current && business?.getSnapshot().active?.hostId !== recoveryHostId) setForcedHost(recoveryHostId);
    if (!ready) overlay?.refresh({ recover: true });
    void directory?.refresh();
  }, [business, directory, overlay, ready, recoveryHostId, retryRecovery]);

  useEffect(() => {
    if (!recoveryHostId) return;
    if (active?.hostId === recoveryHostId || connectingId === recoveryHostId) onConnectionStatus("connecting");
    else if (targetPresence === "offline" && !forceDial) onConnectionStatus("offline");
    else if (!business || !overlay || admissionBlocked || targetDenied || !targetCanConnect || targetRetry?.nextAt === null) onConnectionStatus("failed");
    else if (phoneOffline) onConnectionStatus("phoneOffline");
    else if (targetRetry?.refreshing) onConnectionStatus("refreshing");
    else onConnectionStatus("connecting");
  }, [active, admissionBlocked, business, connectingId, forceDial, onConnectionStatus, overlay, recoveryHostId,
    phoneOffline, targetCanConnect, targetDenied, targetPresence, targetRetry]);

  useEffect(() => {
    if (!hasWorkbench || inboxOpening || !foreground || phoneOffline || !ready || !business || !targetHostId || !targetOriginalName || !targetCanConnect
      || active || connectingId || targetDenied || (targetPresence === "offline" && !forceDial)) return;
    if (targetRetry?.nextAt === null) return;
    const attempts = targetRetry?.attempts ?? 0;
    const timer = setTimeout(() => {
      const registrationId = overlay?.getReadyRegistrationId();
      const current = directory?.getSnapshot();
      if (!registrationId || dial.current || business.getSnapshot().active || !isCurrentHome() || business.defaultNetwork?.getSnapshot() === "offline") return;
      if (current?.denied.has(targetHostId) && !retryDenied) return;
      if (current?.rows && !current.rows.some(row => row.hostId === targetHostId && instanceAvailability(row, accountId).connect)) return;
      if (current && computerPresence(current, targetHostId) === "offline" && !forceDial) return;
      const controller = new AbortController();
      const { signal } = controller;
      dial.current = { hostId: targetHostId, controller };
      setConnectingId(targetHostId);
      if (forceDial) setForcedHost(null);
      setNotice("");
      // A successful socket that closes immediately also consumes a retry until it stays connected.
      void business.connect({ hostId: targetHostId, displayName: targetOriginalName, registrationId, signal })
        .catch(() => ({ ok: false, error: "connection-unavailable" } as const)).then((result: PlatformBusinessConnectResult) => {
          if (signal.aborted || !isCurrentHome() || dial.current?.controller !== controller) return;
          const delay = result.ok ? foregroundConnectRetryMs(attempts, "ok") : foregroundFailureDelay(attempts, result);
          if (!result.ok) {
            if (hostAccessDenied(result)) setSelection(current => current?.hostId === targetHostId ? { ...current, retryDenied: false } : current);
            const reason = failureLabel(result, "", true);
            setNotice(delay === null ? reason : `${reason}，${Math.ceil(delay / 1000)} 秒后重试`);
          }
          const nextAttempts = !result.ok && result.code === "ERR_BRIDGE_UNAVAILABLE" ? 0 : attempts + 1;
          setRetry({ hostId: targetHostId, attempts: nextAttempts, nextAt: delay === null ? null : Date.now() + delay,
            networkRetry: !result.ok && networkRetryCanWake(result),
            refreshing: !result.ok && result.authorityRefreshing === true });
        }).finally(() => {
          if (dial.current?.controller !== controller) return;
          dial.current = null;
          setConnectingId(null);
        });
    }, Math.max(0, (targetRetry?.nextAt ?? 0) - Date.now()));
    return () => clearTimeout(timer);
  }, [accountId, active, business, connectingId, directory, forceDial, foreground, hasWorkbench, inboxOpening, isCurrentHome, overlay, ready, retryDenied,
    phoneOffline, targetCanConnect, targetDenied, targetHostId, targetOriginalName, targetPresence, targetRetry]);

  const registrationId = ready && hasWorkbench ? overlay?.getReadyRegistrationId() : null;
  const registrationEpoch = directory?.getRegistration()?.epoch;
  const showingTasks = visible || !!taskList?.visible;
  const tasks = useHomeTasks({ enabled: showingTasks && foreground && !phoneOffline, hasWorkbench, registrationId,
    epoch: registrationEpoch, directory: instances, business, botStore, accountId, client, unread: notifPrefs.unread });
  const latestTasks = useRef(tasks.snapshot);
  latestTasks.current = tasks.snapshot;
  const readerScope = JSON.stringify([registrationId, registrationEpoch, tasks.available.map(row => row.revision).sort(),
    botState?.bots.map(row => JSON.stringify([row.nodeId, row.bot.botId, row.grantEpoch])).sort()]);
  const readerGeneration = useRef(readerScope);
  useEffect(() => {
    if (readerGeneration.current === readerScope) return;
    readerGeneration.current = readerScope;
    listReaders.clear();
    returnTo.current = null;
    setCenter(undefined);
  }, [readerScope, listReaders]);

  const closeComputerPicker = () => setComputerPicker(false);
  const openGlobalInbox = (bucket?: TaskBucket, itemKey?: string) => {
    Keyboard.dismiss();
    setComputerPicker(false);
    setCenter({ bucket, itemKey });
    if (!tasks.busy && !itemKey) tasks.requestRefresh();
  };
  const closeGlobalInbox = () => {
    setCenter(undefined);
    opening.current = null;
    setInboxOpening(null);
  };
  const openFromInbox = (item: HomeTask, presentation?: "sheet" | "full", group?: boolean) => {
    if (!isCurrentHome() || opening.current !== null) return;
    const latest = latestTasks.current.items.find(row => row.key === item.key);
    if (!latest || latest.updatedAt !== item.updatedAt || JSON.stringify(latest.origin) !== JSON.stringify(item.origin)
      || (latest.expiresAt !== undefined && latest.expiresAt <= client.sampleTrustedTime().now)) {
      showToast("此事项已变化，请刷新后重新选择", "warn");
      return;
    }
    const { key, origin: target } = item;
    if (target.kind === "bot") {
      if (!botStore?.prepareHomeTask(latest, presentation, group)) { showToast("原话题或授权已变化，请刷新后核实", "warn"); return; }
      opening.current = key;
      openBot(target.nodeId, target.botId);
      return;
    }
    const current = directory?.getSnapshot();
    const instance = current?.rows?.find(row => row.hostId === target.hostId);
    if (!business || !registrationId || registrationId !== overlay?.getReadyRegistrationId() || !instance
      || current?.denied.has(target.hostId) || !instanceAvailability(instance, accountId).connect) {
      showToast("这台电脑当前不可用，请刷新后重试", "warn");
      return;
    }
    const previous = tasks.available.find(row => row.hostId === active?.hostId);
    if (active && previous) {
      const { workspaceId, archivedFilter } = business.getSnapshot();
      returnTo.current = { hostId: active.hostId, bindingId: active.bindingId, revision: previous.revision, registrationId,
        workspaceId, archivedFilter };
    }
    cancelDial();
    setRetry(null);
    setNotice("");
    setForcedHost(null);
    opening.current = key;
    setInboxOpening(key);
    setSelection({ hostId: target.hostId, reconnect: true, retryDenied: true });
    void business
      .openHostSession(
        {
          hostId: target.hostId,
          registrationId,
          displayName: instance.displayName || target.hostId,
          sessionId: target.sessionId,
          expectedBindingId: target.expectedBindingId,
          policyRevision: target.policyRevision,
          ...(target.pending ? { pending: target.pending } : {}),
        },
        () => opening.current === key && isCurrentHome() && overlay?.getReadyRegistrationId() === registrationId
          && !directory?.getSnapshot().denied.has(target.hostId),
      )
      .catch(() => ({ ok: false } as const))
      .then((result) => {
        if (opening.current !== key || !isCurrentHome()) return;
        if (result.ok) {
          if (result.pendingSettled) showToast("该待处理项已结算，已打开对应会话", "info");
          else if (result.pendingStatus) showToast(pendingOpenMessages[result.pendingStatus], "warn");
        } else {
          showToast("无法打开目标会话，请检查电脑连接或权限", "warn");
        }
      }).finally(() => {
        if (opening.current === key) { opening.current = null; setInboxOpening(null); }
      });
  };
  useEffect(() => {
    if (!showingTasks || !foreground || inboxOpening !== null) return;
    opening.current = null;
    const saved = returnTo.current;
    if (!saved) return;
    returnTo.current = null;
    if (!business || registrationId !== saved.registrationId
      || !tasks.available.some(row => row.revision === saved.revision)) return;
    if (active?.hostId === saved.hostId) {
      const latest = business.getSnapshot();
      if (active.bindingId !== saved.bindingId || latest.active !== active || latest.sessionId !== null) return;
      if (saved.workspaceId !== latest.workspaceId && (!saved.workspaceId || latest.workspaces?.some(row => row.workspaceId === saved.workspaceId))) {
        business.selectWorkspace(saved.workspaceId);
      }
      if (latest.archivedFilter !== saved.archivedFilter) void business.setArchivedFilter(saved.archivedFilter)
        .catch(() => { if (business.getSnapshot().active === active) showToast("未能恢复归档筛选，请刷新会话", "warn"); });
      return;
    }
    const scope = recent?.getCachedScope(saved.hostId);
    if (scope?.bindingId !== saved.bindingId) return;
    recent?.setPreferredWorkspace(scope, saved.workspaceId, false);
    chooseComputer(saved.hostId);
  }, [showingTasks, foreground, inboxOpening, registrationId, recent, active, tasks.available, business, showToast]);
  const computers = new Map<string, Computer>();
  for (const instance of instances.rows ?? []) {
    computers.set(instance.hostId, { hostId: instance.hostId, ...computerPresentation(instances, instance.hostId), instance });
  }
  for (const cached of hosts) {
    const listed = computers.get(cached.hostId);
    if (listed) listed.cached = cached;
    else computers.set(cached.hostId, { hostId: cached.hostId, ...computerPresentation(instances, cached.hostId, cached.displayName), cached });
  }
  if (active && !computers.has(active.hostId)) {
    computers.set(active.hostId, { hostId: active.hostId, ...computerPresentation(instances, active.hostId, business?.getSnapshot().hostLabel) });
  }
  const selectedComputer = (active ? computers.get(active.hostId) : undefined)
    ?? (selection ? computers.get(selection.hostId) : undefined)
    ?? (targetHostId ? computers.get(targetHostId) : undefined)
    ?? hosts.map(host => computers.get(host.hostId)).find(Boolean);
  const selectedId = selectedComputer?.hostId;
  const live = business && active;
  const connected = Boolean(live);
  const selectedPresence = selectedId === undefined ? "unknown" : computerPresence(instances, selectedId);
  const selectedOffline = !connected && selectedPresence === "offline";
  const waitingForConnection = Boolean(business && overlay) && selectedId === targetHostId && foreground && targetCanConnect && !targetDenied
    && !admissionBlocked && targetRetry?.nextAt !== null && (!selectedOffline || forceDial);
  const showConnecting = connectingId !== null || waitingForConnection;
  const offlineLabel = selectedOffline && selectedComputer ? `${selectedComputer.title} 离线` : null;
  const connectionLabel = homeConnectionLabel({
    showConnecting, connecting: connectingId !== null, networkReady: ready && !phoneOffline, offlineLabel,
    denied: targetDenied, notice, presence: selectedPresence,
  });
  const listNotice = instances.failure && failureLabel(instances.failure, "查询电脑");
  const cachedHost = selectedComputer?.cached;
  const cachedScope = cachedHost && recent?.getCachedScope(cachedHost.hostId);

  function refreshComputers() {
    tasks.requestRefresh();
    if (!dial.current) {
      setRetry(null);
      if (targetPresence === "offline") setForcedHost(targetHostId);
    }
    void directory?.refresh();
    if (!ready) overlay?.refresh({ recover: true });
  }

  function chooseComputer(hostId: string, retryOffline = false) {
    haptic("selection");
    Keyboard.dismiss();
    cancelDial();
    setRetry(null);
    setNotice("");
    setForcedHost(retryOffline ? hostId : null);
    setSelection({ hostId, reconnect: true, retryDenied: true });
    const current = business?.getSnapshot().active;
    if (current && current.hostId !== hostId) business?.disconnect();
    if (!ready) overlay?.refresh();
  }

  function computerStatus(computer: Computer) {
    if (connectingId === computer.hostId) return { status: "正在连接", indicator: <SyncIcon size={15} color={colors.textSecondary} /> };
    if (active?.hostId === computer.hostId) return { status: "已连接", indicator: <DotIcon size={8} color={colors.online} /> };
    const available = computer.instance && instanceAvailability(computer.instance, accountId);
    const denied = instances.denied.has(computer.hostId) ? "平台拒绝访问" : available && !available.connect ? available.reason : null;
    if (denied) return { status: denied, indicator: <LockIcon size={15} color={colors.warn} /> };
    const presence = computerPresence(instances, computer.hostId);
    if (presence === "offline") return { status: "电脑离线", indicator: <OfflineIcon size={15} color={colors.textSecondary} /> };
    if (presence === "online") return { status: "电脑在线 · 手机未连接", indicator: null };
    return { status: computer.cached ? "状态未知 · 有本机缓存" : "电脑状态未知", indicator: <QuestionCircleIcon size={15} color={colors.textSecondary} /> };
  }

  function canChoose(computer: Computer) {
    return Boolean(computer.cached || (business && computer.instance && instanceAvailability(computer.instance, accountId).connect));
  }

  const openBot = useCallback((nodeId: string, botId: string, initialSettings = false) => {
    Keyboard.dismiss();
    const personalScope = botStore?.findPersonalBot(nodeId, botId) ? botStore.getSnapshot().personal.scope ?? undefined : undefined;
    navigate({ name: "bot_chat", nodeId, botId, personalScope, ...(initialSettings && { initialSettings }) });
  }, [botStore, navigate]);

  const showAccountLibrary = Boolean(botStore && accountLibrary) && showsAccountLibraryEntry(botState);
  const openAccountLibrary = useCallback(() => {
    setDrawer(false);
    const scope = botStore?.getSnapshot().personal.scope;
    if (scope == null || !showsAccountLibraryEntry(botStore?.getSnapshot())) return;
    navigate({ name: "bot_account_library", personalScope: scope });
  }, [botStore, navigate]);

  const openGroup = useCallback((target: BotGroupTarget) => {
    const scope = groupController?.getSnapshot().scope;
    if (scope == null) return;
    Keyboard.dismiss();
    navigate({ name: "bot_group_chat", nodeId: target.nodeId, groupId: target.groupId, groupScope: scope, ...(target.shared ? { shared: true } : {}) });
  }, [groupController, navigate]);

  // The header "+" opens the create screen, which offers 「个人 Bot | 群聊」 for whichever sides exist.
  const openCreateEntry = useCallback(() => {
    const personalSnapshot = botStore?.getSnapshot().personal;
    const groupSnapshot = groupController?.getSnapshot();
    if (!personalSnapshot || !showsHomeCreateButton(botCreateOptions(personalSnapshot, groupSnapshot))) return;
    Keyboard.dismiss();
    navigate({
      name: "bot_create",
      personalScope: personalSnapshot.scope,
      ...(groupSnapshot?.scope != null ? { groupScope: groupSnapshot.scope } : {}),
    });
  }, [botStore, groupController, navigate]);

  const refreshBotsAndDirectory = useCallback(() => {
    tasks.requestRefresh();
    void botStore?.refreshDirectory();
    void groupController?.refreshDirectory();
    void groupController?.refreshSharedDirectory();
    void directory?.refresh();
  }, [botStore, directory, groupController, tasks.requestRefresh]);

  useEffect(() => {
    if (!visible || !showBotHome) setConnectionsOpen(false);
  }, [showBotHome, visible]);
  useEffect(() => {
    const visibleBots = visible && showBotHome;
    groupController?.setHomeVisible(visibleBots);
    return () => groupController?.setHomeVisible(false);
  }, [groupController, showBotHome, visible]);
  const toggleHomeMode = useCallback(() => {
    if (!canSwitchMode) return;
    Keyboard.dismiss();
    haptic("selection");
    const next = mode === "bots" ? "workbench" : "bots";
    setModeGreeting({ mode: next, request: requestAvatarMotion("greet") });
    // Navigation must remain usable even if the account's local preferences cannot be saved.
    void botPrefsStore?.setHomeMode(next).then(() => {
      if (isCurrentHome() && botPrefsStore.getSnapshot().homeMode !== next) showToast("切换成功，但未能保存首页偏好", "warn");
    });
  }, [mode, botPrefsStore, canSwitchMode, haptic, isCurrentHome, showToast]);

  const summaryProps = { snapshot: tasks.snapshot, openingKey: inboxOpening, onOpenItem: openFromInbox, onOpenCenter: openGlobalInbox,
    offline: phoneOffline, listSyncedAt: !showBotHome ? cachedHost?.listSyncedAt : undefined };
  const openForgeList = useCallback((initialTab: ForgeListFilter) => {
    Keyboard.dismiss();
    setComputerPicker(false);
    navigate({ name: "forge_list", initialTab });
  }, [navigate]);
  const openForgeDetail = useCallback((url: string) => {
    Keyboard.dismiss();
    setComputerPicker(false);
    navigate({ name: "forge_detail", url, returnTo: "home" });
  }, [navigate]);
  const openWorkbenchTaskList = useCallback((bucket: TaskBucket, itemKey?: string) => {
    Keyboard.dismiss();
    setComputerPicker(false);
    navigate({ name: "task_list", initialTab: bucket, ...(itemKey ? { initialItemKey: itemKey } : {}) });
    if (!tasks.busy && !itemKey) tasks.requestRefresh();
  }, [navigate, tasks]);
  const workbenchBotsTopSection = () => <>
    <HomeTaskSummary
      {...summaryProps}
      onShowComputers={openComputerPicker}
      visible={workbenchVisible && !center && foreground}
      onOpenTaskList={openWorkbenchTaskList}
      forge={{
        eligible: forgeState.eligible,
        hostOnline: connected && !phoneOffline,
        hostTitle: selectedComputer?.title,
        state: forgeState,
        onRefresh: () => { void business?.forgeReview?.refresh(); },
        onOpenList: openForgeList,
        onOpenDetail: openForgeDetail,
      }}
    />
    {hasWorkbench && canSwitchMode && botStore && <WorkbenchBotsSection
        snapshot={botState}
        prefs={botPrefs}
        prefsStore={botPrefsStore}
        unread={notifPrefs.unread}
        mutedTargets={notifPrefs.mutedTargets}
        onOpenBot={openBot}
        onShowAll={toggleHomeMode}
        visible={workbenchVisible}
        onToast={showToast}
      />}
  </>;

  function openComputerPicker() {
    Keyboard.dismiss();
    setComputerPicker(true);
  }
  const computerChips = [...computers.values()].map(computer => {
    const selected = selectedId === computer.hostId;
    const opensPicker = !frame.landscape && active?.hostId === computer.hostId;
    const pressable = active?.hostId !== computer.hostId && connectingId !== computer.hostId && canChoose(computer);
    const { status, indicator } = computerStatus(computer);
    return <ComputerChip key={computer.hostId} title={computer.title} iconKey={computer.iconKey} status={status}
      block={frame.landscape} indicator={indicator}
      unread={hostUnreadBadge(computer.hostId)}
      selected={selected} opensPicker={opensPicker} disabled={!opensPicker && !pressable}
      onPress={opensPicker ? openComputerPicker : pressable ? () => chooseComputer(computer.hostId) : undefined} />;
  });
  function workbenchChrome(onSearch?: () => void) {
    return <>
      <View style={[styles.header, frame.landscape && styles.compactHeader]}>
        <View style={styles.headerLeftGroup}>
          <MenuButton label="打开菜单" onPress={() => { Keyboard.dismiss(); setDrawer(true); }}><MenuIcon color={colors.text} /></MenuButton>
          {frame.landscape ? <MenuButton label={computerRailOpen ? "收起电脑列表" : "展开电脑列表"}
            expanded={computerRailOpen} onPress={() => setComputerRailOpen(open => !open)}>
            <SidebarIcon color={computerRailOpen ? colors.text : colors.textSecondary} />
          </MenuButton> : null}
        </View>
        <WhaleModeSwitcher
          mode="workbench"
          canSwitch={canSwitchMode}
          showBadge={canSwitchMode}
          greeting={workbenchVisible && modeGreeting?.mode === "workbench" ? modeGreeting.request : undefined}
          onToggle={toggleHomeMode}
        />
        <View style={styles.headerRightGroup}>
          {onSearch ? <MenuButton label="搜索会话" onPress={onSearch}><SearchIcon color={colors.text} /></MenuButton>
            : <MenuButton label="刷新" disabled={listing && (botState?.refreshingDirectory === true || !botStore)} onPress={() => {
              refreshComputers();
              void botStore?.refreshDirectory();
            }}><RefreshIcon color={colors.text} /></MenuButton>}
        </View>
      </View>
      {!ready && phase && phase !== "idle" && (
        <View style={styles.overlayNoteRow}>
          <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary })}>
            {overlayLabels[phase]}
          </Text>
        </View>
      )}
    </>;
  }
  function computerColumn() {
    return <View style={[styles.computerColumn, { width: frame.railWidth, borderRightColor: colors.hairline, paddingBottom: insets.bottom }]}>
      <Text style={text(fonts.tiny, { color: colors.textTertiary, weight: "600", marginHorizontal: metrics.space.sm, marginTop: metrics.space.xs })}>电脑</Text>
      <ComputerRail offset={computerColumnOffset} vertical>
        {computerChips}
      </ComputerRail>
      <Pressable accessibilityRole="button" accessibilityLabel="电脑管理与任务概览" onPress={openComputerPicker}
        style={({ pressed }) => [styles.computerMore, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
        <View style={styles.moreIcon}>
          <DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} />
        </View>
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>电脑与任务</Text>
      </Pressable>
    </View>;
  }
  const connectionNote = !live && selectedComputer ? <View style={styles.connectionStatus}>
    <View pointerEvents="none" style={styles.connectionSweep}>
      <IndeterminateBar active={workbenchVisible && foreground && showConnecting} color={sessionAvatarRing("connecting", resolvedScheme)} />
    </View>
    <View style={{ flex: 1 }}>
      <Text accessibilityLiveRegion="polite" numberOfLines={2} style={text(fonts.tiny, { color: colors.textSecondary })}>{connectionLabel}</Text>
    </View>
  </View> : null;
  function header(onSearch?: () => void) {
    if (frame.landscape) return null;
    return <>
      {workbenchChrome(onSearch)}
      <View style={[styles.computerRail, { borderBottomColor: colors.hairline }]}>
        <ComputerRail offset={computerOffset}>
          {computerChips}
        </ComputerRail>
        {!active && <MenuButton label="电脑管理与任务概览" onPress={openComputerPicker}>
          <ChevronDownIcon size={14} color={colors.textSecondary} />
        </MenuButton>}
      </View>
      {connectionNote}
    </>;
  }
  const openLandscapeSearch = searchAvailable ? () => searchBridge.current?.() : undefined;
  const renderCachedSessions = cachedHost ? (status?: ReactNode) => <CachedHomeSessions key={cachedHost.hostId}
    host={cachedHost} visible={workbenchVisible} status={status} topSection={workbenchBotsTopSection()}
    outboxCount={id => cachedScope && workbenchVisible ? outbox?.getItems(cachedScope, id).length ?? 0 : 0}
    onSelectWorkspace={id => { if (cachedScope) recent?.setPreferredWorkspace(cachedScope, id); }}
    onOpen={sessionId => onOpenCachedSession(cachedHost.hostId, sessionId)} /> : undefined;
  const businessPanel = live ? <PlatformBusinessPanel key={JSON.stringify(active)} business={business} visible={workbenchVisible} computerTitle={selectedComputer?.title}
    outboxCount={id => workbenchVisible ? outbox?.getItems(active, id).length ?? 0 : 0}
    renderHeader={frame.landscape ? () => null : header}
    searchBridge={frame.landscape ? searchBridge : undefined}
    onSearchAvailable={frame.landscape ? onSearchAvailable : undefined}
    renderTopSection={workbenchBotsTopSection}
    onPickComputer={tasks.available.length > 1 ? openComputerPicker : undefined}
    taskItems={tasks.snapshot.sources.flatMap(source => source.key === `host:${active?.hostId}` ? source.items : [])}
    forgeBindingsBySession={forgeState.bindingsBySession}
    forgeEligible={forgeState.eligible}
    onOpenForgeDetail={openForgeDetail}
    onRefreshTasks={tasks.requestRefresh}
    listReaders={listReaders}
    recentHosts={hosts.filter(host => tasks.available.some(row => row.hostId === host.hostId)
      && recent?.getCachedScope(host.hostId)?.registrationId === registrationId)}
    onSelectRecentWorkspace={(hostId, workspaceId) => {
      const scope = recent?.getCachedScope(hostId);
      const now = directory?.getSnapshot();
      if (!isCurrentHome() || !scope || scope.registrationId !== overlay?.getReadyRegistrationId() || scope.accountId !== accountId
        || !now?.rows?.some(row => row.hostId === hostId && instanceAvailability(row, accountId).connect) || now.denied.has(hostId)
        || !recent?.getSnapshot().hosts.find(host => host.hostId === hostId)?.workspaces?.some(row => row.workspaceId === workspaceId)) {
        showToast("该工作区已失效，请刷新电脑列表", "warn");
        return;
      }
      recent.setPreferredWorkspace(scope, workspaceId);
      chooseComputer(hostId);
    }}
    renderCachedSessions={renderCachedSessions}
    unread={notifPrefs.unread}
    mutedTargets={notifPrefs.mutedTargets}
    readPreferredWorkspace={() => recent?.getSnapshot().hosts.find(host => host.hostId === active.hostId)?.preferredWorkspaceId ?? null}
    onWorkspaceChange={id => recent?.setPreferredWorkspace(active, id)} onNewSession={onNewSession} onToast={showToast} /> : null;
  const offlineWorkbench = renderCachedSessions?.() ?? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom }}>
    {workbenchBotsTopSection()}
    <View style={{ flexGrow: 1, justifyContent: "center" }}>
      {showConnecting || (!selectedComputer && instances.rows === null && !instances.failure && directory)
        ? <HomeLoading label={phoneOffline ? "正在等待手机网络恢复…" : selectedComputer ? `正在连接 ${selectedComputer.title}…` : "正在查询电脑…"} />
        : <HomeEmpty title={selectedComputer?.title ?? (computers.size ? "选择一台电脑" : instances.failure ? "暂时无法查询电脑" : "暂无可用电脑")}>
          <Hint>{notice || (!business ? "电脑连接服务不可用" : !selectedComputer && !ready ? phase ? overlayLabels[phase] : "托管网络服务不可用"
            : instances.rows?.length === 0 ? "请联系平台管理员分配电脑。" : listNotice || null)}</Hint>
          {instances.failure && <ActionButton label="重新查询" onPress={refreshComputers} disabled={listing} />}
          {selectedComputer && !instances.failure && canChoose(selectedComputer) && !admissionBlocked && business && overlay &&
            <ActionButton label="连接电脑" onPress={() => chooseComputer(selectedComputer.hostId, selectedOffline)} />}
        </HomeEmpty>}
    </View>
  </ScrollView>;
  const refreshingBots = botState?.refreshingDirectory === true || personal?.refreshing === true || groups.refreshing || groups.refreshingShared;
  return <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
    <View style={{ flex: 1 }} pointerEvents={center || taskList ? "none" : "auto"} accessibilityElementsHidden={!!center || !!taskList}
      importantForAccessibility={center || taskList ? "no-hide-descendants" : "auto"}>
    <HomeSurface bots={showBotHome} visible={visible}>
    {botStore && (showBotHome || canSwitchMode) && <HomePane active={showBotHome}>
      <View style={[styles.header, frame.landscape && styles.compactHeader, { borderBottomColor: colors.hairline, borderBottomWidth: StyleSheet.hairlineWidth }]}>
        <View style={styles.headerLeftGroup}>
          <MenuButton label="打开菜单" onPress={() => { Keyboard.dismiss(); setDrawer(true); }}><MenuIcon color={colors.text} /></MenuButton>
        </View>
        <WhaleModeSwitcher
          mode="bots"
          canSwitch={canSwitchMode}
          showBadge
          greeting={visible && showBotHome && modeGreeting?.mode === "bots" ? modeGreeting.request : undefined}
          onToggle={toggleHomeMode}
        />
        <View style={styles.headerRightGroup}>
          <MenuButton label="搜索 Bot 和群聊" onPress={() => botSearch.current?.focus()}><SearchIcon color={colors.text} /></MenuButton>
          {showCreate ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={homeCreateButtonLabel(createOptions)}
              onPress={openCreateEntry}
              style={({ pressed }) => [
                styles.botCreateCircle,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.bgRow : colors.bg,
                },
              ]}
            >
              <PlusIcon size={20} color={colors.text} />
              {personal?.createIntent ? <View style={[styles.createResumeDot, { backgroundColor: colors.warn }]} /> : null}
            </Pressable>
          ) : (
            <MenuButton label="刷新 Bot 列表" disabled={botState?.refreshingDirectory === true} onPress={refreshBotsAndDirectory}>
              <RefreshIcon color={colors.text} />
            </MenuButton>
          )}
        </View>
      </View>
      <KeyboardViewport>
        <HomeTaskSummary {...summaryProps} compact visible={visible && showBotHome && !center && foreground} />
        <ScrollView ref={botList} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
          onScroll={event => { if (!botQuery.trim()) botOffset.current = event.nativeEvent.contentOffset.y; }}
          onContentSizeChange={() => {
            if (!botQuery.trim() && restoreBotOffset.current !== null) {
              botList.current?.scrollTo({ y: restoreBotOffset.current, animated: false });
              restoreBotOffset.current = null;
            }
          }}
          refreshControl={<RefreshControl refreshing={refreshingBots && (botState?.directoryStatus !== "loading" || Boolean(botState?.cachedBots?.length))} onRefresh={refreshBotsAndDirectory}
            colors={[colors.text]} tintColor={colors.text} />}>
          <BotHomeSection
            visible={visible && showBotHome}
            snapshot={botState}
            botStore={botStore}
            prefs={botPrefs}
            prefsStore={botPrefsStore}
            hasWorkbench={hasWorkbench}
            onOpenBot={openBot}
            onCreateBot={openCreateEntry}
            onOpenDrawer={() => { Keyboard.dismiss(); setDrawer(true); }}
            onRefresh={refreshBotsAndDirectory}
            onToast={showToast}
            searchQuery={botQuery}
            organizing={organize}
            compact={frame.landscape}
            groups={groups}
            unread={notifPrefs.unread}
            mutedTargets={notifPrefs.mutedTargets}
            onOpenGroup={openGroup}
          />
          {!botQuery.trim() && <View style={{ paddingVertical: metrics.space.md }}>
            <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "700", paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm })}>常用入口</Text>
            <SheetRow title="本机助手" icon={<SparkIcon size={20} />} trailing={<ChevronRightIcon />}
              onPress={() => { Keyboard.dismiss(); navigate({ name: "local_assistant" }); }} />
            <SheetRow title="设置与授权" icon={<SlidersIcon size={20} />} trailing={<ChevronRightIcon />}
              onPress={() => { Keyboard.dismiss(); navigate({ name: "settings" }); }} />
          </View>}
        </ScrollView>
        <BotHomeToolbar bottomInset={insets.bottom} inputRef={botSearch} query={botQuery} onQueryChange={query => {
          if (!botQuery.trim() && query.trim()) {
            restoreBotOffset.current = botOffset.current;
            botList.current?.scrollTo({ y: 0, animated: false });
          }
          setBotQuery(query);
        }} organizing={organize} onOrganize={() => { Keyboard.dismiss(); setOrganize(value => !value); }} onOpenConnections={() => {
          Keyboard.dismiss();
          setConnectionsOpen(true);
        }} />
      </KeyboardViewport>
      {visible && showBotHome && connectionsOpen ? <AppConnectionsModal client={client} onClose={() => setConnectionsOpen(false)} /> : null}
    </HomePane>}
    {(!showBotHome || hasWorkbench) && <HomePane active={!showBotHome}>
    {frame.landscape ? <>
      {workbenchChrome(openLandscapeSearch)}
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
        {computerRailOpen ? computerColumn() : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          {connectionNote}
          {businessPanel ?? offlineWorkbench}
        </View>
      </View>
    </> : businessPanel ?? <>
      {header()}
      {offlineWorkbench}
    </>}
    </HomePane>}
    </HomeSurface>
    </View>
    <CodexSheet visible={workbenchVisible && computerPicker} title="选择电脑" bottomInset={insets.bottom}
      placement={frame.landscape ? "end" : "bottom"} onClose={closeComputerPicker}>
      {business && ready && !instances.failure && Boolean(available?.length) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, marginHorizontal: metrics.space.xl }}>
          <ActionButton label="全部任务" variant="primary" size="sm" disabled={connectingId !== null}
            onPress={() => { closeComputerPicker(); openWorkbenchTaskList("running"); }} />
          <ActionButton label={tasks.busy ? "正在读取任务概览…" : "刷新任务概览"}
            size="sm" disabled={tasks.busy || connectingId !== null} onPress={tasks.requestRefresh} />
        </View>
      )}
      {[...computers.values()].map(computer => {
        const mode = computer.instance?.mode === "shared" ? "共享" : computer.instance?.mode === "exclusive" ? "独享" : undefined;
        const connectedHere = active?.hostId === computer.hostId;
        const onPress = connectedHere ? closeComputerPicker : connectingId !== computer.hostId && canChoose(computer) ? () => {
          closeComputerPicker();
          chooseComputer(computer.hostId);
        } : undefined;
        return <ComputerPickerRow key={computer.hostId} title={computer.title} iconKey={computer.iconKey} mode={mode} status={computerStatus(computer).status}
          summary={instances.denied.has(computer.hostId) ? undefined : overviewLabel(tasks.overview.get(computer.hostId))} unread={hostUnreadBadge(computer.hostId)}
          selected={selectedId === computer.hostId} connected={connectedHere && connected}
          onPress={onPress} />;
      })}
      {computers.size === 0 && <Hint style={styles.pickerHint}>{listing ? "正在查询电脑…" : "暂无可用电脑"}</Hint>}
      {!ready && !selectedOffline && <Hint style={styles.pickerHint}>{phase ? overlayLabels[phase] : "托管网络服务不可用"}</Hint>}
      {!!notice && <Hint style={styles.pickerHint}>{notice}</Hint>}
      {!!listNotice && <Hint style={styles.pickerHint}>{listNotice}</Hint>}
      <SheetRow icon={<ComputerIcon />} title="电脑管理" onPress={() => { closeComputerPicker(); navigate({ name: "computers" }); }} />
      {!listing ? <SheetRow icon={<RefreshIcon />} title="刷新电脑" onPress={refreshComputers} />
        : <Hint style={styles.pickerHint}>正在刷新电脑…</Hint>}
      {business && selectedId && (active || connectingId || targetHostId === selectedId) &&
        <SheetRow title={active ? "断开当前前台连接" : "停止自动连接"} icon={<PowerIcon />} danger onPress={() => {
          closeComputerPicker();
          cancelDial();
          setSelection({ hostId: selectedId, reconnect: false });
          setRetry(null);
          setNotice("");
          recent?.setPreferred(null);
          business.disconnect();
        }} />}
    </CodexSheet>
    <GlobalInboxSheet key={readerScope} visible={visible && !!center} bottomInset={insets.bottom}
      leftInset={frame.landscape && computerRailOpen && !showBotHome ? frame.railWidth : 0}
      botOnly={!hasWorkbench} initialBucket={center?.bucket} initialItemKey={center?.itemKey}
      offline={phoneOffline} listSyncedAt={summaryProps.listSyncedAt}
      snapshot={tasks.snapshot} busy={tasks.busy} openingKey={inboxOpening} onDetailChange={tasks.onDetailChange}
      onOpenItem={openFromInbox} onRefresh={tasks.requestRefresh} onClose={closeGlobalInbox} />
    <Drawer visible={visible && drawer} onClose={() => setDrawer(false)} title="Cetus"
      brand={<Image source={whaleMark} style={{ width: 34, height: 34 }} resizeMode="contain" />}>
      <View style={[styles.accountEntry, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
        <SheetRow title={displayName} note="账号管理" accessibilityLabel={`${displayName}，账号管理`}
          icon={<Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{[...displayName][0]}</Text>}
          onPress={() => { setDrawer(false); navigate({ name: "platform_account" }); }} />
      </View>
      <SheetRow title="本机助手" icon={<SparkIcon />} onPress={() => { setDrawer(false); navigate({ name: "local_assistant" }); }} />
      {showAccountLibrary && <SheetRow title="我的记忆与 Skills" note="按 Bot 节点分别保存" icon={<ThinkIcon />}
        onPress={openAccountLibrary} />}
      {hasWorkbench && active && (nasAvailable ? <SheetRow title="NAS 文件" icon={<FileIcon />} note={selectedComputer?.title ?? "当前电脑"}
        onPress={() => {
          const nas = business?.nasFor(active);
          setDrawer(false);
          if (!isCurrentHome() || !nas || nas.status() !== "ready") {
            showToast("当前连接无法读取 NAS，请检查电脑连接", "warn");
            return;
          }
          navigate({ name: "platform_nas", client: nas, computerTitle: selectedComputer?.title ?? "当前电脑" });
        }} /> : <Hint style={{ paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm }}>
        当前连接未提供 NAS 读取能力
      </Hint>)}
      {(hasWorkbench || (instances.rows?.length ?? 0) > 0) && <SheetRow title="电脑管理" icon={<ComputerIcon />} onPress={() => { setDrawer(false); navigate({ name: "computers" }); }} />}
      {openConnections && <SheetRow title="连接与设备" icon={<SyncIcon />} onPress={() => { setDrawer(false); openConnections(); }} />}
      <SheetRow title="设置" icon={<GearIcon />} onPress={() => { setDrawer(false); navigate({ name: "settings" }); }} />
    </Drawer>
    {taskList && <View style={StyleSheet.absoluteFill}>
      <TaskListScreen {...taskList} snapshot={tasks.snapshot} offline={phoneOffline} busy={tasks.busy}
        openingKey={inboxOpening} onDetailChange={tasks.onDetailChange} onRefresh={tasks.requestRefresh}
        onOpenItem={openFromInbox} />
    </View>}
    <ToastHost bottomOffset={insets.bottom + 24} />
  </View>;
}

// Retain native scroll offsets and expanded groups without laying the inactive list out at zero height.
function HomePane({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!active && !visited) return null;
  return <View style={active ? styles.activePane : styles.hiddenPane} pointerEvents={active ? "auto" : "none"}
    importantForAccessibility={active ? "auto" : "no-hide-descendants"} accessibilityElementsHidden={!active}>
    {children}
  </View>;
}

function MenuButton({ label, children, onPress, disabled = false, expanded }: {
  label: string;
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, ...(expanded !== undefined && { expanded }) }}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.icon, { backgroundColor: pressed || expanded ? colors.bgRow : "transparent", opacity: disabled ? 0.45 : 1 }]}>
    {children}
  </Pressable>;
}

function ComputerRail({ offset, vertical = false, children }: { offset: RefObject<number>; vertical?: boolean; children: ReactNode }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const initialOffset = useRef(vertical ? { x: 0, y: offset.current } : { x: offset.current, y: 0 }).current;
  const restored = useRef(false);
  return <ScrollView ref={scroll} horizontal={!vertical} fadingEdgeLength={vertical ? 0 : 28} showsHorizontalScrollIndicator={false}
    keyboardShouldPersistTaps="handled" style={styles.computerScroll}
    contentContainerStyle={vertical ? styles.computerColumnChips : styles.computerChips} contentOffset={initialOffset} scrollEventThrottle={32}
    onScroll={({ nativeEvent }) => { offset.current = vertical ? nativeEvent.contentOffset.y : nativeEvent.contentOffset.x; }}
    onContentSizeChange={() => {
      if (restored.current) return;
      restored.current = true;
      if (initialOffset.x > 0 || initialOffset.y > 0) scroll.current?.scrollTo({ ...initialOffset, animated: false });
    }}>
    {children}
  </ScrollView>;
}

function ComputerChip({ title, iconKey, status, indicator, unread, selected, disabled, opensPicker, block = false, onPress }: {
  title: string;
  iconKey: ComputerIconKey;
  status: string;
  indicator: ReactNode;
  unread?: { readonly count: number; readonly label: string; readonly muted: boolean } | null | undefined;
  selected: boolean;
  disabled: boolean;
  opensPicker: boolean;
  block?: boolean;
  onPress?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const unreadLabel = unread ? `，${unread.count} 条未读${unread.muted ? "（已静音）" : ""}` : "";
  return <Pressable accessible accessibilityRole={onPress ? "button" : "text"} accessibilityLabel={`${title}，${status}${unreadLabel}`}
    accessibilityHint={opensPicker ? "选择电脑、管理电脑与查看任务概览" : undefined}
    accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.computerChip, block && styles.computerChipBlock, {
       backgroundColor: selected ? colors.v2Soft : colors.bg,
      opacity: pressed ? 0.7 : 1,
    }]}>
    <ComputerIcon iconKey={iconKey} size={18} color={selected ? colors.text : colors.textSecondary} />
    <Text numberOfLines={1} style={text(fonts.body, { flexShrink: 1, color: selected ? colors.text : colors.textSecondary,
      weight: selected ? "600" : "500" })}>{title}</Text>
    {indicator}
    {opensPicker && <ChevronDownIcon size={12} color={colors.text} />}
    {unread ? <View style={[styles.unreadBadge, unread.muted
      ? { backgroundColor: colors.bgPill, borderWidth: 1, borderColor: colors.borderStrong }
      : { backgroundColor: colors.danger }]}>
      <Text style={text(fonts.micro, { color: unread.muted ? colors.textTertiary : colors.invert, weight: "700" })}>{unread.label}</Text>
    </View> : null}
  </Pressable>;
}

function overviewLabel(summary: PlatformHostOverview | "loading" | "unavailable" | undefined): string | undefined {
  if (summary === undefined) return undefined;
  if (summary === "loading") return "等待读取任务…";
  if (summary === "unavailable" || (summary.running === undefined && summary.pending === undefined)) return "任务状态未知";
  const at = new Date(summary.checkedAt).toLocaleTimeString();
  const count = (n?: number) => n === undefined || (summary.partial && !n) ? "—" : `${n}${summary.partial ? "+" : ""}`;
  return [`运行中 ${count(summary.running)}`, `待处理 ${count(summary.pending)}`, `${at} 查询`].join(" · ");
}

function ComputerPickerRow({ title, iconKey, mode, status, summary, unread, selected, connected, onPress }: {
  title: string;
  iconKey: ComputerIconKey;
  mode?: string;
  status: string;
  summary?: string | undefined;
  unread?: { readonly count: number; readonly label: string; readonly muted: boolean } | null | undefined;
  selected: boolean;
  connected: boolean;
  onPress: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const detail = mode ? `${mode} · ${status}` : status;
  const unreadLabel = unread ? `${unread.count} 条未读${unread.muted ? "（已静音）" : ""}` : undefined;
  return <ListRow onPress={onPress} accessibilityLabel={[title, detail, summary, unreadLabel].filter(Boolean).join("，")}
    style={[styles.pickerRow, { backgroundColor: selected ? colors.bgRow : "transparent" }]}>
    <View style={styles.pickerIcon}><ComputerIcon iconKey={iconKey} color={connected ? colors.online : colors.textSecondary} /></View>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={text(fonts.body, { weight: selected ? "600" : "500", color: colors.text })}>{title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{detail}</Text>
      {summary && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{summary}</Text>}
    </View>
    {unread ? <View style={[styles.unreadBadge, unread.muted
      ? { backgroundColor: colors.bgPill, borderWidth: 1, borderColor: colors.borderStrong }
      : { backgroundColor: colors.danger }]}>
      <Text style={text(fonts.micro, { color: unread.muted ? colors.textTertiary : colors.invert, weight: "700" })}>{unread.label}</Text>
    </View> : null}
  </ListRow>;
}

const styles = StyleSheet.create({
  activePane: { flex: 1 },
  hiddenPane: { ...StyleSheet.absoluteFill, opacity: 0 },
  // Both sides share the free width equally, so the centre lockup stays centred however many buttons each side holds.
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.sm },
  compactHeader: { minHeight: 48 },
  headerLeftGroup: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-start" },
  headerRightGroup: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 },
  overlayNoteRow: { paddingHorizontal: metrics.space.lg, paddingBottom: 2 },
  botCreateCircle: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", position: "relative" },
  createResumeDot: { position: "absolute", top: 7, right: 7, width: 8, height: 8, borderRadius: 4 },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  computerRail: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs, borderBottomWidth: StyleSheet.hairlineWidth,
    paddingLeft: 0, paddingRight: metrics.space.sm, paddingVertical: metrics.space.sm },
  computerScroll: { flex: 1 },
  accountEntry: { marginHorizontal: metrics.space.lg, marginBottom: metrics.space.md, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  computerChips: { paddingLeft: metrics.space.xl, paddingRight: metrics.space.md, gap: metrics.space.sm, alignItems: "center" },
  computerChip: { maxWidth: 210, minHeight: 44, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
    flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderRadius: 24 },
  computerChipBlock: { maxWidth: undefined, alignSelf: "stretch", borderRadius: 12 },
  computerColumn: { borderRightWidth: StyleSheet.hairlineWidth },
  computerColumnChips: { paddingHorizontal: metrics.space.sm, paddingBottom: metrics.space.sm, gap: metrics.space.xs },
  computerMore: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.md, margin: metrics.space.xs, borderRadius: 12 },
  moreIcon: { flexDirection: "row", alignItems: "center", gap: 3 },
  connectionStatus: { position: "relative", flexDirection: "row", alignItems: "center",
    paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.sm, paddingBottom: 2 },
  connectionSweep: { position: "absolute", left: 0, right: 0, top: -1 },
  pickerHint: { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm },
  pickerIcon: { width: 26, alignItems: "center" },
  pickerRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.md + 2 },
  unreadBadge: { minWidth: 18, minHeight: 18, borderRadius: 12, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", flexShrink: 0 },
});
