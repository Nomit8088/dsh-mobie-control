import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, BackHandler, StyleSheet, Text, View } from "react-native";
import type { BotDshDispatchReceipt, BotPushBotResolveResponse, BotPushGroupResolveResponse } from "@dsh-mobile/protocol";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { newSessionDraftKey, type NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import { NewSessionScreen } from "./NewSessionScreen.tsx";
import { PageTransition } from "../ui/codex/PageTransition.tsx";
import { useCodexColors } from "../ui/codex/tokens.ts";
import { NotificationBannerHost } from "../ui/components/NotificationBannerHost.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import type { ActiveSurface, NotificationBannerItem } from "../store/notification-center.ts";
import {
  approvalNavigation,
  executeNotificationNavigation,
  targetKeyForDestination,
  type ApprovalNavigation,
  type BotChatDestination,
  type BotConfirmDestination,
  type BotGroupNavigationOutcome,
  type BotNavigationOutcome,
  type DshNavigationOutcome,
  type NotificationDestination,
  type NotificationNavigationAdapters,
} from "../store/notification-navigation.ts";
import type { PlatformNotificationOpenOutcome } from "../store/platform-business.ts";
import type { BotPushThreadOpenOutcome } from "../store/bot-store.ts";
import { PlatformChatScreen } from "./PlatformChatScreen.tsx";
import { PlatformCachedChatScreen, type SessionRecoveryStatus } from "./PlatformCachedChatScreen.tsx";
import { PlatformHomeScreen } from "./PlatformHomeScreen.tsx";
import { PlatformNasScreen } from "./PlatformNasScreen.tsx";
import { ForgeListScreen } from "./ForgeListScreen.tsx";
import { ForgeDetailScreen } from "./ForgeDetailScreen.tsx";
import { DeliverablePreviewModal } from "../ui/codex/DeliverablePreview.tsx";
import { OutcomeDraftContext, type OutcomeDraft } from "../ui/codex/DispatchOutcome.tsx";
import { OutcomePreview } from "../ui/codex/OutcomePreview.tsx";
import { bindOutcome, saveOutcome, type OutcomeCoord, type OutcomeRequest, type OpenedOutcome } from "../chat/dispatch-outcome.ts";
import { pickOutcomeFolder } from "../preview/share-outcome.ts";
import { BotChatScreen } from "./BotChatScreen.tsx";
import { BotGroupChatScreen } from "./BotGroupChatScreen.tsx";
import { BotGroupCreateScreen, BotGroupSettingsScreen } from "./BotGroupSettingsScreen.tsx";
import { BotSharedGroupCreateScreen, BotSharedGroupInvitesScreen, BotSharedGroupJoinScreen, BotSharedGroupSettingsScreen } from "./BotSharedGroupScreens.tsx";
import type { BotGroupTarget } from "../store/bot-group-store.ts";
import { BotGroupMemoryScreen } from "./BotMemoryScreen.tsx";
import { BotAccountLibraryScreen } from "./BotAccountLibraryScreen.tsx";
import { CreatePersonalBotScreen } from "./CreatePersonalBotScreen.tsx";
import { botCreateOptions } from "../ui/codex/bot-create-view.ts";
import { getEmptyBotStoreSnapshot, noBotStoreSubscription } from "../store/bot-store.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import { LocalAssistantScreen } from "./LocalAssistantScreen.tsx";
import { DeviceControlScreen } from "./DeviceControlScreen.tsx";
import { SettingsAboutScreen, SettingsAppearanceScreen, SettingsNotificationsScreen, SettingsScreen } from "./SettingsScreen.tsx";
import { WebhookSettingsScreen } from "./WebhookSettingsScreen.tsx";
import { PlatformAccountScreen } from "./PlatformAccountScreen.tsx";
import { PlatformComputersScreen, PlatformComputerDetailScreen } from "./PlatformComputersScreen.tsx";
import { computerPresentation, emptyComputers, noComputersSubscription } from "../store/platform-computers.ts";
import { recoveryDraftText, restoreCachedSelection, type SessionRecoveryTarget } from "../store/platform-session-recovery.ts";
import { openBotDshReceipt } from "../store/bot-dsh-view.ts";

const noBusinessSubscription = () => () => {};
const noBusinessState = () => null;
const noRecent = () => null;

type OpeningBotState = {
  readonly destination: BotChatDestination | BotConfirmDestination;
  readonly hint?: boolean;
  readonly sequence: number;
  readonly pushTarget?: BotPushBotResolveResponse;
  readonly authorized: () => boolean;
  readonly routes: ReturnType<typeof useAppStoreApi> extends { getState(): { routes: infer R } } ? R : never;
  readonly expiresAt: number;
};

type OpeningGroupState = {
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: boolean;
  readonly confirmId?: string;
  readonly pushTarget?: BotPushGroupResolveResponse;
  readonly authorized: () => boolean;
  readonly routes: ReturnType<typeof useAppStoreApi> extends { getState(): { routes: infer R } } ? R : never;
  readonly expiresAt: number;
};

function mapDshOutcome(outcome: PlatformNotificationOpenOutcome): DshNavigationOutcome {
  switch (outcome.status) {
    case "opened":
      return outcome.pendingStatus ? `pending-${outcome.pendingStatus}` : outcome.pendingSettled ? "pending-settled" : "opened";
    case "session-deleted":
      return "session-missing";
    case "offline":
      return "offline-unavailable";
    case "denied":
      return "denied";
    case "expired":
      return "dropped";
  }
}

function mapBotOutcome(outcome: BotPushThreadOpenOutcome): BotNavigationOutcome {
  switch (outcome) {
    case "opened":
      return "opened";
    case "thread-deleted-fallback-main":
      return "thread-missing";
    case "offline-cache":
      return "offline-cache";
    case "offline-unavailable":
      return "offline-unavailable";
    case "revoked":
      return "denied";
    case "dropped":
      return "dropped";
  }
}


export function AppNavigator() {
  const colors = useCodexColors();
  const insets = useScreenInsets();
  const store = useAppStoreApi();
  const routes = useAppStore((state) => state.routes);
  const route = routes[routes.length - 1] ?? { name: "home" as const };
  const parent = routes.at(-2);
  // A workbench session opened from private chat covers it without discarding its reader or draft.
  const botRoute = route.name === "bot_chat" ? route : route.name === "home" && parent?.name === "bot_chat" ? parent : undefined;
  const { platformBusiness: business, platformAccount, platformOverlay, platformComputers, platformRecent: recent,
    platformPush, pluginClipboard, observePlatformNotificationTaps, botStore, botCache, botAccountLibrary,
    notificationPrefs, notificationCenter, appEventStream, workbenchAvailability } = useAppStore(state => state.deps);
  const activeBotThreadId = useSyncExternalStore(botStore?.subscribe ?? noBotStoreSubscription, () => {
    const currentBot = botStore?.getSnapshot().active;
    return currentBot?.activeThreadId ?? currentBot?.context?.threadId ?? null;
  });
  const botScope = useSyncExternalStore(botStore?.subscribe ?? noBotStoreSubscription,
    () => (botStore?.getSnapshot() ?? getEmptyBotStoreSnapshot()).personal.scope);
  const routeScope = route.name === "bot_create" || route.name === "bot_chat" || route.name === "bot_account_library"
    ? route.personalScope : undefined;
  const groupController = botStore?.groups;
  const groupScope = useSyncExternalStore(groupController?.subscribe ?? noBotStoreSubscription,
    () => groupController?.getSnapshot().scope ?? null);
  const groupRoute = routes.find(item => item.name === "bot_group_chat");
  const activeGroupRoute = groupRoute && groupRoute.groupScope === groupScope ? groupRoute : undefined;
  const groupSettingsRoute = routes.find(item => item.name === "bot_group_settings");
  const groupSettings = groupSettingsRoute?.groupScope === groupScope ? groupSettingsRoute : undefined;
  const groupNodeId = activeGroupRoute?.nodeId;
  const groupId = activeGroupRoute?.groupId;
  const groupShared = activeGroupRoute?.shared;
  const sharedGroupRetired = useSyncExternalStore(groupController?.subscribe ?? noBotStoreSubscription, () => {
    const active = groupController?.getSnapshot().active;
    return Boolean(groupShared && active?.retired && active.groupId === groupId && active.nodeId === groupNodeId);
  });
  const back = useAppStore(state => state.back);
  const businessState = useSyncExternalStore(business?.subscribe ?? noBusinessSubscription, business?.getSnapshot ?? noBusinessState);
  const cache = useSyncExternalStore(recent?.subscribe ?? noBusinessSubscription, recent?.getSnapshot ?? noRecent);
  const [newSession, setNewSession] = useState<NewSessionDraftTarget | null>(null);
  const [recovery, setRecovery] = useState<SessionRecoveryTarget | null>(null);
  const [offlineDraft, setOfflineDraft] = useState<{ target: SessionRecoveryTarget; epoch?: number; text: string } | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<SessionRecoveryStatus>("connecting");
  const [failedRecovery, setFailedRecovery] = useState<{ target: SessionRecoveryTarget; generation: number; retry: number } | null>(null);
  const [retryRecovery, setRetryRecovery] = useState(0);
  const recoveryRef = useRef<SessionRecoveryTarget | null>(null);
  const draftBusy = useRef(false);
  const replaceRecovery = useCallback((target: SessionRecoveryTarget | null) => {
    recoveryRef.current = target;
    setRecovery(target);
    setOfflineDraft(null);
    setRetryRecovery(0);
    setConnectionStatus("connecting");
    setFailedRecovery(null);
  }, []);
  const closeChat = useCallback(() => {
    replaceRecovery(null);
    business?.closeSelection();
    const stack = store.getState().routes;
    if (stack.at(-1)?.name === "home" && stack.at(-2)?.name === "bot_chat") store.getState().back();
  }, [business, replaceRecovery, store]);

  const login = platformAccount?.getAuthorizedSession();
  const active = !newSession ? businessState?.active ?? null : null;
  const selected = active ? businessState?.sessionId ?? null : null;
  const previewSelection = useRef<{ from: typeof route; returnTo?: typeof route; hostId: string;
    bindingId: string; generation: number; sessionId: string } | undefined>(undefined);
  // Keep file/stat on this session while the Bot is open. A plain Back must not enter that session.
  useLayoutEffect(() => {
    const last = previewSelection.current;
    if (!last || route === last.from) return;
    previewSelection.current = undefined;
    const current = business?.getSnapshot();
    if (route === last.returnTo && current?.sessionId === last.sessionId && current.active?.hostId === last.hostId
      && current.active.bindingId === last.bindingId && current.active.connectionGeneration === last.generation) {
      business?.closeSelection();
    }
  }, [route, business]);
  const cachedHost = cache?.hosts.find(host => host.hostId === recovery?.hostId);
  const cachedTarget = recovery && cachedHost && login?.loginSessionId === recovery.loginSessionId
    && recent?.isCacheTarget(recovery.hostId, recovery.sessionId, recovery.bindingId) ? recovery : null;
  const recovering = route.name === "home" && !newSession && cachedTarget;
  const matchesSelection = recovering && active?.hostId === recovering.hostId && active.bindingId === recovering.bindingId
    && selected === recovering.sessionId;
  const cachedHostScope = recovering ? recent?.getCachedHostScope(recovering.hostId) ?? null : null;
  const draftText = recoveryDraftText(recovering, cachedHostScope?.registrationEpoch, offlineDraft);
  // Do not unmount the offline composer while the user is still editing this exact session.
  const readyWithDraft = matchesSelection && businessState?.history !== null && draftText.length > 0;
  const liveChat = selected !== null && (!matchesSelection || businessState?.history !== null || (!!businessState?.previewChat && !draftText)) && !readyWithDraft;
  const cachedChat = recovering && !liveChat ? recovering : null;
  const reader = liveChat && active && selected ? recent?.readerFor(active.hostId, selected, active.bindingId)
    : cachedChat ? recent?.readerFor(cachedChat.hostId, cachedChat.sessionId, cachedChat.bindingId) : undefined;
  const cachedRow = cachedHost?.sessionList?.find(row => row.sessionId === cachedChat?.sessionId)
    ?? cachedHost?.sessions.find(row => row.sessionId === cachedChat?.sessionId);
  const cachedWorkspace = cachedHost?.workspaces?.find(row => row.workspaceId === cachedRow?.workspaceId)?.title;
  const history = cachedChat ? recent?.getHistory(cachedChat.hostId, cachedChat.sessionId, cachedChat.bindingId) ?? null : null;
  const visibleHost = newSession?.scope.hostId ?? cachedChat?.hostId ?? active?.hostId;
  const computerTitle = useSyncExternalStore(platformComputers?.subscribe ?? noComputersSubscription, () => visibleHost
    ? computerPresentation(platformComputers?.getSnapshot() ?? emptyComputers(), visibleHost,
      newSession?.hostLabel ?? (cachedChat ? cachedHost?.displayName : businessState?.hostLabel)).title
    : undefined);
  const homeVisible = route.name === "home" && !liveChat && !cachedChat && newSession === null;
  const taskList = routes.find(item => item.name === "task_list");
  const taskListVisible = route.name === "task_list" && !liveChat;
  const showSession = (route.name === "home" || route.name === "task_list") && liveChat;

  const openCachedSession = useCallback((hostId: string, sessionId: string) => {
    const scope = recent?.getCachedScope(hostId);
    const currentLogin = platformAccount?.getAuthorizedSession();
    if (!scope || scope.accountId !== currentLogin?.accountId || !recent?.isCacheTarget(hostId, sessionId, scope.bindingId)) return;
    replaceRecovery({ hostId, sessionId, bindingId: scope.bindingId, loginSessionId: currentLogin.loginSessionId });
  }, [platformAccount, recent, replaceRecovery]);

  useLayoutEffect(() => {
    // Remember the authorized selection while the socket is live so a transient disconnect can keep the reader open.
    if (route.name !== "home" || !active || selected === null || !login) return;
    const previous = recoveryRef.current;
    if (previous?.hostId === active.hostId && previous.sessionId === selected && previous.bindingId === active.bindingId
      && previous.loginSessionId === login.loginSessionId) return;
    if (recent?.isCacheTarget(active.hostId, selected, active.bindingId)) {
      replaceRecovery({ hostId: active.hostId, sessionId: selected, bindingId: active.bindingId, loginSessionId: login.loginSessionId });
    } else if (previous) replaceRecovery(null);
  }, [active, businessState?.history, login, recent, replaceRecovery, route.name, selected]);

  useEffect(() => {
    if (recovery && !cachedTarget) replaceRecovery(null);
  }, [cachedTarget, recovery, replaceRecovery]);

  useEffect(() => {
    if (!recovering || !business || active?.hostId !== recovering.hostId || active.bindingId !== recovering.bindingId) return;
    let cancelled = false;
    let attempted = false;
    const current = () => !cancelled && recoveryRef.current === recovering
      && store.getState().routes.at(-1)?.name === "home" && business.getSnapshot().active === active
      && platformAccount?.getAuthorizedSession()?.loginSessionId === recovering.loginSessionId
      && recent?.isCacheTarget(recovering.hostId, recovering.sessionId, recovering.bindingId) === true;
    const resume = () => {
      if (attempted || AppState.currentState !== "active" || !current()) return;
      const initial = business.getSnapshot();
      if (initial.sessionId !== null) return;
      attempted = true;
      void restoreCachedSelection(business, recovering.sessionId, current).catch(() => {
        if (current()) setFailedRecovery({ target: recovering, generation: active.connectionGeneration, retry: retryRecovery });
      });
    };
    const app = AppState.addEventListener("change", resume);
    resume();
    return () => { cancelled = true; app.remove(); };
  }, [active, business, platformAccount, recent, recovering, retryRecovery, store]);

  const retryChat = () => {
    if (!cachedChat) return;
    if (matchesSelection) business?.closeSelection();
    setConnectionStatus("connecting");
    setRetryRecovery(value => value + 1);
  };
  const recoveryFailed = (matchesSelection && businessState?.historyStatus === "failed")
    || (failedRecovery?.target === cachedChat && failedRecovery.generation === active?.connectionGeneration && failedRecovery.retry === retryRecovery);
  const cachedChatStatus = readyWithDraft ? "draft" : recoveryFailed ? "failed" : cachedChat && active?.hostId === cachedChat.hostId ? "syncing" : connectionStatus;

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const state = store.getState();
      const before = state.routes;
      if (before.at(-1)?.name === "platform_nas") return false;
      if ((before.at(-1)?.name === "task_list" || (before.at(-1)?.name === "home" && before.at(-2)?.name === "bot_chat"))
        && business?.getSnapshot().sessionId != null) {
        closeChat();
        return true;
      }
      if (before.length > 1) {
        state.back();
        return store.getState().routes !== before;
      }
      if (newSession !== null) {
        if (!draftBusy.current) setNewSession(null);
        return true;
      }
      if (!recoveryRef.current && (business?.getSnapshot().sessionId ?? null) === null) return false;
      closeChat();
      return true;
    });
    return () => subscription.remove();
  }, [business, closeChat, newSession, store]);

  const buildNotificationAdapters = useCallback((
    isScopeCurrent: () => boolean,
    overrides?: Partial<Pick<NotificationNavigationAdapters, "openDshSession" | "openDshPending" | "openBotChat" | "openBotConfirm" | "openBotGroup">>,
  ): NotificationNavigationAdapters => {
    const openOfflineCache: NonNullable<NotificationNavigationAdapters["openOfflineCache"]> = async (destination) => {
      if (destination.kind === "dsh-session" || destination.kind === "dsh-pending") {
        const currentLogin = platformAccount?.getAuthorizedSession();
        const scope = recent?.getCachedScope(destination.hostId);
        if (!currentLogin || !scope || scope.accountId !== currentLogin.accountId
          || !recent?.isCacheTarget(destination.hostId, destination.sessionId, scope.bindingId)) {
          return false;
        }
        setNewSession(null);
        replaceRecovery({
          hostId: destination.hostId,
          sessionId: destination.sessionId,
          bindingId: scope.bindingId,
          loginSessionId: currentLogin.loginSessionId,
        });
        store.setState({ routes: [{ name: "home" }] });
        return true;
      }
      if (destination.kind === "bot-chat" || destination.kind === "bot-confirm") {
        if (!botStore) return false;
        const dirEntry = botStore.getSnapshot().bots.find(b => b.nodeId === destination.nodeId && b.bot.botId === destination.botId);
        const hasCachedHistory = Boolean(
          botCache?.getActiveHistory(destination.nodeId, destination.botId, dirEntry?.grantEpoch)?.messages.length,
        );
        const cachedInSummary = botStore.getSnapshot().cachedBots.some(
          b => b.nodeId === destination.nodeId && b.botId === destination.botId,
        );
        if (!hasCachedHistory && !cachedInSummary) return false;
        const personalScope = botStore.findPersonalBot(destination.nodeId, destination.botId)
          ? botStore.getSnapshot().personal.scope ?? undefined
          : undefined;
        setNewSession(null);
        store.setState({
          routes: [{ name: "home" }, { name: "bot_chat", nodeId: destination.nodeId, botId: destination.botId, personalScope }],
        });
        return true;
      }
      if (destination.kind === "bot-group" && !destination.shared) {
        if (!groupController || groupScope === null) return false;
        const activeGroup = groupController.getSnapshot().active;
        if (
          activeGroup
          && !activeGroup.shared
          && activeGroup.nodeId === destination.nodeId
          && activeGroup.groupId === destination.groupId
          && activeGroup.messages.length > 0
        ) {
          setNewSession(null);
          store.setState({
            routes: [
              { name: "home" },
              { name: "bot_group_chat", nodeId: destination.nodeId, groupId: destination.groupId, groupScope },
            ],
          });
          return true;
        }
        return false;
      }
      // Shared collaboration groups are forbidden from offline cache by D3 and executeNotificationNavigation.
      return false;
    };

    const openDshBanner = async (
      destination: Extract<NotificationDestination, { kind: "dsh-session" | "dsh-pending" }>,
    ): Promise<DshNavigationOutcome> => {
      const registrationId = platformComputers?.getRegistration()?.registrationId ?? platformOverlay?.getReadyRegistrationId();
      if (!business || !registrationId) {
        return platformComputers?.getSnapshot().denied.has(destination.hostId) ? "denied" : "offline-unavailable";
      }
      const res = await business.openHostSession({
        hostId: destination.hostId,
        registrationId,
        sessionId: destination.sessionId,
        ...(destination.kind === "dsh-pending"
          ? { pending: { kind: destination.pendingKind, pendingId: destination.pendingId } }
          : {}),
      }, isScopeCurrent);
      if (!isScopeCurrent()) return "dropped";
      if (res.ok) {
        setNewSession(null);
        replaceRecovery(null);
        store.setState({ routes: [{ name: "home" }] });
        return res.pendingStatus ? `pending-${res.pendingStatus}` : res.pendingSettled ? "pending-settled" : "opened";
      }
      const snap = business.getSnapshot();
      if (platformComputers?.getSnapshot().denied.has(destination.hostId)) return "denied";
      if (snap.active?.hostId === destination.hostId && snap.sessions !== null
        && !snap.sessions.some(row => row.sessionId === destination.sessionId)) {
        return "session-missing";
      }
      return "offline-unavailable";
    };

    return {
      isScopeCurrent,
      openDshSession: overrides?.openDshSession ?? openDshBanner,
      openDshPending: overrides?.openDshPending ?? openDshBanner,
      openBotChat: overrides?.openBotChat ?? (async () => "offline-unavailable"),
      openBotConfirm: overrides?.openBotConfirm ?? (async () => "offline-unavailable"),
      openBotGroup: overrides?.openBotGroup ?? (async (destination): Promise<BotGroupNavigationOutcome> => {
        if (!groupController || groupScope === null) return "offline-unavailable";
        setNewSession(null);
        store.setState({
          routes: [
            { name: "home" },
            {
              name: "bot_group_chat",
              nodeId: destination.nodeId,
              groupId: destination.groupId,
              groupScope,
              ...(destination.shared ? { shared: true } : {}),
            },
          ],
        });
        return "opened";
      }),
      openDshHostHome: () => {
        setNewSession(null);
        replaceRecovery(null);
        business?.closeSelection();
        store.setState({ routes: [{ name: "home" }] });
      },
      openBotMainThread: () => {
        // `openPushThreadWithOutcome` already switches to the main topic before reporting fallback.
      },
      openOfflineCache,
      goHome: () => {
        setNewSession(null);
        replaceRecovery(null);
        business?.closeSelection();
        store.setState({ routes: [{ name: "home" }] });
      },
      showToast: (toast) => {
        store.getState().showToast(toast.text, toast.tone);
      },
      onOpened: (destination) => {
        const key = targetKeyForDestination(destination);
        notificationCenter?.dismissTargetBanners(key);
        notificationPrefs?.markRead(key);
      },
    };
  }, [
    botCache,
    botStore,
    business,
    groupController,
    groupScope,
    notificationCenter,
    notificationPrefs,
    platformAccount,
    platformComputers,
    platformOverlay,
    recent,
    replaceRecovery,
    store,
  ]);

  useEffect(() => {
    if (!notificationCenter && !appEventStream) return;
    const isActive = AppState.currentState === "active";
    notificationCenter?.setAppForeground(isActive);
    appEventStream?.setForeground(isActive);
    const sub = AppState.addEventListener("change", (next) => {
      const nextActive = next === "active";
      notificationCenter?.setAppForeground(nextActive);
      appEventStream?.setForeground(nextActive);
    });
    return () => sub.remove();
  }, [appEventStream, notificationCenter]);

  const surfaceKind: ActiveSurface["kind"] = homeVisible
    ? "home"
    : showSession && active && selected !== null
      ? "dsh"
      : route.name === "home" && cachedChat
        ? "dsh"
        // A long press opens management without reading the underlying chat or clearing its reminders.
        : route.name === "bot_chat" && !route.initialSettings && (routeScope === undefined || routeScope === botScope)
          ? "bot"
          : route.name === "bot_group_chat" && activeGroupRoute
            ? "bot-group"
            : "other";
  const surfaceHostId = surfaceKind === "dsh" ? (liveChat && active ? active.hostId : cachedChat?.hostId ?? "") : "";
  const surfaceSessionId = surfaceKind === "dsh" ? (liveChat && selected !== null ? selected : cachedChat?.sessionId ?? "") : "";
  const surfaceNodeId = surfaceKind === "bot" && route.name === "bot_chat"
    ? route.nodeId
    : surfaceKind === "bot-group" && activeGroupRoute
      ? activeGroupRoute.nodeId
      : "";
  const surfaceBotId = surfaceKind === "bot" && route.name === "bot_chat" ? route.botId : "";
  const surfaceGroupId = surfaceKind === "bot-group" && activeGroupRoute ? activeGroupRoute.groupId : "";
  const surfaceShared = surfaceKind === "bot-group" && activeGroupRoute?.shared === true;
  const surfaceThreadId = surfaceKind === "bot" ? (activeBotThreadId ?? undefined) : undefined;

  useEffect(() => {
    if (!notificationCenter) return;
    if (surfaceKind === "dsh" && surfaceHostId && surfaceSessionId) {
      notificationCenter.setActiveSurface({ kind: "dsh", hostId: surfaceHostId, sessionId: surfaceSessionId });
    } else if (surfaceKind === "bot" && surfaceNodeId && surfaceBotId) {
      notificationCenter.setActiveSurface({
        kind: "bot",
        nodeId: surfaceNodeId,
        botId: surfaceBotId,
        ...(surfaceThreadId ? { threadId: surfaceThreadId } : {}),
      });
    } else if (surfaceKind === "bot-group" && surfaceNodeId && surfaceGroupId) {
      notificationCenter.setActiveSurface({
        kind: "bot-group",
        nodeId: surfaceNodeId,
        groupId: surfaceGroupId,
        shared: surfaceShared,
      });
    } else if (surfaceKind === "home") {
      notificationCenter.setActiveSurface({ kind: "home" });
    } else {
      notificationCenter.setActiveSurface({ kind: "other" });
    }
  }, [
    notificationCenter,
    surfaceBotId,
    surfaceGroupId,
    surfaceHostId,
    surfaceKind,
    surfaceNodeId,
    surfaceSessionId,
    surfaceShared,
    surfaceThreadId,
  ]);

  const openNotificationDestinationRef = useRef<(destination: NotificationDestination, expiresAt?: number,
    current?: () => boolean, eventId?: string, hint?: boolean) => void>(() => {});

  useEffect(() => {
    if (!business && !observePlatformNotificationTaps) return;
    let revision = 0;
    const openDshTarget = (
      destination: Extract<NotificationDestination, { kind: "dsh-session" | "dsh-pending" }>,
      run: (current: () => boolean) => Promise<PlatformNotificationOpenOutcome>,
      authorized = () => true,
    ) => {
      if (draftBusy.current) return;
      const attempt = ++revision;
      const routesBefore = store.getState().routes;
      const loginAtStart = platformAccount?.getAuthorizedSession()?.loginSessionId;
      const current = () =>
        revision === attempt
        && store.getState().routes === routesBefore
        && AppState.currentState === "active"
        && loginAtStart !== undefined
        && platformAccount?.getAuthorizedSession()?.loginSessionId === loginAtStart
        && authorized();
      const execute = async (): Promise<DshNavigationOutcome> => {
        const outcome = await run(current);
        if (!current()) return "dropped";
        if (outcome.status === "opened") {
          setNewSession(null);
          replaceRecovery(null);
          store.setState({ routes: [{ name: "home" }] });
        }
        return mapDshOutcome(outcome);
      };
      void executeNotificationNavigation(
        destination,
        buildNotificationAdapters(current, {
          openDshSession: execute,
          openDshPending: execute,
        }),
      );
    };
    const stopOnline = observePlatformNotificationTaps?.((target) => {
      if (!business) return;
      const destination: NotificationDestination = target.pending
        ? {
            kind: "dsh-pending",
            hostId: target.scope.hostId,
            sessionId: target.sessionId,
            pendingId: target.pending.pendingId,
            pendingKind: target.pending.kind,
            ...(target.accessRevision !== undefined ? { accessRevision: target.accessRevision } : {}),
          }
        : {
            kind: "dsh-session",
            hostId: target.scope.hostId,
            sessionId: target.sessionId,
          };
      openDshTarget(destination, (current) => business.openFromNotificationWithOutcome(target, current));
    }, (...args) => openNotificationDestinationRef.current(...args));
    const stopPush = business ? platformPush?.observeOpens((target, authorized) => {
      const registration = platformComputers?.getRegistration();
      if (!registration) return;
      const destination: NotificationDestination = target.kind === "session/turn-ended"
        ? { kind: "dsh-session", hostId: target.hostId, sessionId: target.sessionId }
        : {
            kind: "dsh-pending",
            hostId: target.hostId,
            sessionId: target.sessionId,
            pendingId: target.pendingId,
            pendingKind: target.kind === "approval/request" ? "approval" : "question",
          };
      openDshTarget(
        destination,
        (current) => business.openResolvedPushWithOutcome(target, registration.registrationId, current),
        authorized,
      );
    }, () => {
      if (AppState.currentState === "active") {
        store.getState().showToast("提醒已过期，或当前无法访问该会话", "warn");
      }
    }) : undefined;
    return () => { revision++; stopOnline?.(); stopPush?.(); };
  }, [
    buildNotificationAdapters,
    business,
    observePlatformNotificationTaps,
    platformAccount,
    platformComputers,
    platformPush,
    replaceRecovery,
    store,
  ]);

  useLayoutEffect(() => {
    if (routeScope !== undefined && routeScope !== botScope && store.getState().routes.at(-1) === route) back();
  }, [back, botScope, route, routeScope, store]);

  useLayoutEffect(() => {
    if (!("groupScope" in route) || route.groupScope === groupScope || store.getState().routes.at(-1) !== route) return;
    store.setState({ routes: routes.filter(item => !("groupScope" in item)) });
  }, [groupScope, route, routes, store]);

  useLayoutEffect(() => {
    if (sharedGroupRetired) store.setState({ routes: store.getState().routes.filter(item => !("groupScope" in item)) });
  }, [sharedGroupRetired, store]);

  useEffect(() => {
    if (!groupController || groupScope === null || !groupNodeId || !groupId) return;
    const target: BotGroupTarget = { nodeId: groupNodeId, groupId, ...(groupShared ? { shared: true } : {}) };
    groupController.open(target, groupScope);
    return () => groupController.close(target);
  }, [groupController, groupId, groupNodeId, groupScope, groupShared]);

  const [openingBot, setOpeningBot] = useState<OpeningBotState | null>(null);
  const botSequence = useRef(0);
  const [locating, setLocating] = useState<ApprovalNavigation | undefined>();
  const [openingGroup, setOpeningGroup] = useState<OpeningGroupState | null>(null);
  useEffect(() => {
    if (!platformPush || !groupController || groupScope === null) return;
    return platformPush.observeGroupOpens((target, authorized) => {
      if (draftBusy.current || AppState.currentState !== "active" || !authorized()) return;
      setNewSession(null);
      const next: typeof routes = [
        { name: "home" },
        {
          name: "bot_group_chat",
          nodeId: target.nodeId,
          groupId: target.groupId,
          groupScope,
          ...(target.shared ? { shared: true } : {}),
        },
      ];
      setOpeningGroup({
        nodeId: target.nodeId,
        groupId: target.groupId,
        shared: target.shared,
        ...(target.confirmId ? { confirmId: target.confirmId } : {}),
        pushTarget: target,
        authorized,
        routes: next,
        expiresAt: target.expiresAt,
      });
      store.setState({ routes: next });
    }, () => {
      if (AppState.currentState === "active") {
        store.getState().showToast("该群提醒已过期，或当前已无权访问该群", "warn");
      }
    },
    () => !draftBusy.current && AppState.currentState === "active");
  }, [platformPush, groupController, groupScope, store]);

  useEffect(() => {
    if (!openingGroup || !groupController) return;
    if (openingGroup.routes !== routes) { setOpeningGroup(null); return; }
    const { nodeId, groupId, shared, confirmId, authorized, expiresAt } = openingGroup;
    const destination: NotificationDestination = shared
      ? { kind: "bot-group", nodeId, groupId, shared: true }
      : { kind: "bot-group", nodeId, groupId, shared: false, ...(confirmId ? { confirmId } : {}) };
    let stopped = false;
    const current = () => !stopped && store.getState().routes === routes && authorized() && AppState.currentState === "active";
    const settleWith = (outcome: BotGroupNavigationOutcome) => {
      if (stopped || store.getState().routes !== routes) return;
      stopped = true;
      void executeNotificationNavigation(
        destination,
        buildNotificationAdapters(current, {
          openBotGroup: async () => outcome,
        }),
      ).finally(() => {
        if (store.getState().routes === routes && (outcome === "dropped" || (shared && outcome === "offline-unavailable"))) back();
        setOpeningGroup(null);
      });
    };
    const check = () => {
      if (!current()) {
        stopped = true;
        setOpeningGroup(null);
        return;
      }
      const activeGroup = groupController.getSnapshot().active;
      if (!activeGroup || activeGroup.nodeId !== nodeId || activeGroup.groupId !== groupId) return;
      if (activeGroup.retired) {
        settleWith("denied");
        return;
      }
      if (activeGroup.state === "unavailable") {
        settleWith("offline-unavailable");
        return;
      }
      if (activeGroup.state === "offline") {
        if (shared) {
          settleWith("offline-unavailable");
        } else {
          settleWith(activeGroup.messages.length > 0 ? "offline-cache" : "offline-unavailable");
        }
        return;
      }
      if (activeGroup.state === "online") {
        if (!shared && confirmId) {
          const hasConfirm = activeGroup.chain?.activeTurn?.confirmations.some(c => c.confirmId === confirmId) === true;
          settleWith(hasConfirm ? "opened" : "confirm-settled");
        } else {
          settleWith("opened");
        }
      }
    };
    const unsubscribe = groupController.subscribe(check);
    const timer = setTimeout(() => settleWith("offline-unavailable"), Math.max(0, expiresAt - Date.now()));
    check();
    return () => { stopped = true; clearTimeout(timer); unsubscribe(); };
  }, [openingGroup, routes, groupController, buildNotificationAdapters, store, back]);

  const startBotOpen = useCallback((destination: BotChatDestination | BotConfirmDestination,
    authorized: () => boolean, pushTarget?: BotPushBotResolveResponse, expiresAt = pushTarget?.expiresAt, hint = false) => {
    if (!botStore || draftBusy.current || AppState.currentState !== "active" || !authorized()) return;
    const { nodeId, botId } = destination;
    const personalScope = botStore.findPersonalBot(nodeId, botId) ? botStore.getSnapshot().personal.scope ?? undefined : undefined;
    const next: typeof routes = [{ name: "home" }, { name: "bot_chat", nodeId, botId, personalScope }];
    if (destination.kind === "bot-confirm") notificationCenter?.deferApprovalRead(targetKeyForDestination(destination));
    setNewSession(null);
    setLocating(undefined);
    const deadline = Date.now() + 30_000;
    setOpeningBot({ destination, sequence: ++botSequence.current, pushTarget, authorized, routes: next, hint,
      expiresAt: Math.min(deadline, expiresAt ?? deadline) });
    store.setState({ routes: next });
  }, [botStore, notificationCenter, store]);

  useEffect(() => {
    if (!platformPush || !botStore) return;
    return platformPush.observeBotOpens((target, authorized) => {
      const { nodeId, botId, threadId, confirmId } = target;
      startBotOpen(confirmId ? { kind: "bot-confirm", nodeId, botId, threadId, confirmId }
        : { kind: "bot-chat", nodeId, botId, threadId }, authorized, target);
    }, () => {
      if (AppState.currentState === "active") {
        store.getState().showToast("该 Bot 提醒已过期，或当前无法访问该 Bot", "warn");
      }
    },
    () => !draftBusy.current && AppState.currentState === "active");
  }, [platformPush, botStore, store, startBotOpen]);

  useEffect(() => {
    if (!openingBot || !botStore) return;
    if (openingBot.routes !== routes) { setOpeningBot(null); return; }
    const { destination, sequence, pushTarget, authorized, expiresAt } = openingBot;
    const { nodeId, botId, threadId } = destination;
    let disposed = false;
    let stopped = false;
    let reading = false;
    const current = () => !disposed && sequence === botSequence.current && store.getState().routes === routes
      && authorized() && AppState.currentState === "active" && Date.now() < expiresAt;
    const finish = () => {
      stopped = true;
      setOpeningBot(prev => prev === openingBot ? null : prev);
      setLocating(prev => prev?.sequence === sequence ? undefined : prev);
    };
    let valid = current;
    const settleWith = (outcome: BotNavigationOutcome) => {
      if (stopped || disposed || sequence !== botSequence.current) return;
      stopped = true;
      void executeNotificationNavigation(
        destination,
        buildNotificationAdapters(valid, {
          openBotChat: async () => outcome,
          openBotConfirm: async () => outcome,
        }),
      ).finally(() => {
        if (disposed) return;
        if (current() && outcome === "dropped" && destination.kind !== "bot-confirm") back();
        finish();
      });
    };
    const unavailable = () => {
      if (disposed || stopped) return;
      if (current()) store.getState().showToast("无法定位该审批，请核对原话题及访问权限", "warn");
      finish();
    };
    const check = () => {
      if (disposed || stopped) return;
      if (!valid()) return finish();
      const activeBot = botStore.getSnapshot().active;
      if (!activeBot || activeBot.nodeId !== nodeId || activeBot.botId !== botId || reading) return;
      if (activeBot.revokedReason || activeBot.connectionState === "revoked") {
        settleWith("denied");
        return;
      }
      if (activeBot.connectionState === "offline" || activeBot.connectionState === "error") {
        if (destination.kind === "bot-confirm") return unavailable();
        reading = true;
        settleWith(activeBot.offlineReadOnly && activeBot.messages.length > 0 ? "offline-cache" : "offline-unavailable");
        return;
      }
      if (activeBot.connectionState !== "connected" || !activeBot.context || activeBot.offlineReadOnly) return;
      const ctx = activeBot.context;
      if (pushTarget && !platformPush?.canReadBotOpen(pushTarget, ctx)) {
        settleWith("denied");
        return;
      }
      reading = true;
      const sameConnection = () => {
        const active = botStore.getSnapshot().active;
        return current() && active?.context === ctx && active.connectionSerial === activeBot.connectionSerial
          && active.connectionState === "connected" && !active.revokedReason && !active.offlineReadOnly
          && (destination.kind !== "bot-confirm" || Math.min(ctx.leaseExpiresAt, ctx.policyExpiresAt) > Date.now())
          && (!pushTarget || platformPush?.canReadBotOpen(pushTarget, ctx) === true);
      };
      if (destination.kind === "bot-confirm") {
        valid = sameConnection;
        const locate = async (opened: boolean) => {
          if (disposed || stopped) return;
          valid = () => sameConnection() && (!threadId || (botStore.getSnapshot().active?.activeThreadId ?? ctx.threadId) === threadId);
          if (!opened || !valid()) return unavailable();
          if (openingBot.hint) {
            const detail = await botStore.loadPrivateCard(destination.confirmId).catch(() => null);
            if (!detail || !valid() || stopped || detail.card.confirmId !== destination.confirmId
              || detail.card.source.threadId !== threadId) return unavailable();
            const inTopic = valid;
            valid = () => {
              const active = botStore.getSnapshot().active;
              return inTopic() && !!active?.privateCards?.some(card => card.confirmId === destination.confirmId
                && card.source.threadId === threadId && card.decision === "pending"
                && card.expiresAt > Date.now() + (active.privateServerOffset ?? 0));
            };
            if (!valid()) return unavailable();
          }
          setLocating(approvalNavigation(destination, sequence, valid, result => {
            if (disposed || stopped) return;
            if (result === "visible") settleWith("confirm-visible");
            else if (result === "unavailable") unavailable();
            else finish();
          }));
        };
        // Never use the ordinary chat's missing-topic fallback to the main thread.
        if (!threadId || (activeBot.activeThreadId ?? ctx.threadId) === threadId) locate(true);
        else void botStore.refreshPushThread(threadId, () => !stopped && sameConnection()).then(locate, unavailable);
        return;
      }
      void botStore.openPushThreadWithOutcome(threadId ?? ctx.threadId, () => !stopped && sameConnection()).then(
        outcome => settleWith(mapBotOutcome(outcome)),
        () => settleWith("offline-unavailable"),
      );
    };
    const unsubscribe = botStore.subscribe(check);
    const resume = AppState.addEventListener("change", state => { if (state !== "active" && !stopped) finish(); });
    const timer = setTimeout(() => {
      if (!stopped && store.getState().routes === routes) {
        store.getState().showToast("定位超时，请稍后重试", "warn");
        finish();
      }
    }, Math.max(0, expiresAt - Date.now()));
    check();
    return () => { disposed = true; clearTimeout(timer); resume.remove(); unsubscribe(); };
  }, [openingBot, routes, botStore, platformPush, buildNotificationAdapters, store, back]);

  const openNotificationDestination = useCallback((destination: NotificationDestination, expiresAt?: number,
    current?: () => boolean, eventId?: string, hint = false) => {
    if (draftBusy.current || AppState.currentState !== "active") return;
    const loginAtStart = platformAccount?.getAuthorizedSession()?.loginSessionId;
    const baseCurrent = () =>
      AppState.currentState === "active"
      && (!current || current())
      && (!eventId || !notificationCenter?.isRevoked(eventId, targetKeyForDestination(destination)))
      && (expiresAt === undefined || expiresAt > Date.now())
      && loginAtStart !== undefined
      && platformAccount?.getAuthorizedSession()?.loginSessionId === loginAtStart;
    if (!baseCurrent()) return;

    if (destination.kind === "bot-chat" || destination.kind === "bot-confirm") {
      startBotOpen(destination, baseCurrent, undefined, expiresAt, hint);
      return;
    }

    if (destination.kind === "bot-group") {
      if (!groupController || groupScope === null) {
        void executeNotificationNavigation(destination, buildNotificationAdapters(baseCurrent, {
          openBotGroup: async () => "offline-unavailable",
        }));
        return;
      }
      setNewSession(null);
      const next: typeof routes = [
        { name: "home" },
        {
          name: "bot_group_chat",
          nodeId: destination.nodeId,
          groupId: destination.groupId,
          groupScope,
          ...(destination.shared ? { shared: true } : {}),
        },
      ];
      setOpeningGroup({
        nodeId: destination.nodeId,
        groupId: destination.groupId,
        shared: destination.shared,
        ...(destination.confirmId ? { confirmId: destination.confirmId } : {}),
        authorized: baseCurrent,
        routes: next,
        expiresAt: Date.now() + 30_000,
      });
      store.setState({ routes: next });
      return;
    }

    void executeNotificationNavigation(destination, buildNotificationAdapters(baseCurrent));
  }, [startBotOpen, buildNotificationAdapters, groupController, groupScope, platformAccount, notificationCenter, store]);
  openNotificationDestinationRef.current = openNotificationDestination;

  const handleBannerPress = useCallback((banner: NotificationBannerItem) => {
    const destination = banner.destination;
    // Older foreground FCM only knows the Bot. Never infer a topic or a card from it.
    openNotificationDestination(banner.kind === "bot/confirm-request" && destination.kind === "bot-chat"
      ? { kind: "bot-confirm", nodeId: destination.nodeId, botId: destination.botId, confirmId: "" }
      : destination, banner.kind === "bot/confirm-request" ? banner.expiresAt : undefined);
  }, [openNotificationDestination]);

  useEffect(() => {
    if (route.name !== "bot_chat" || surfaceKind !== "bot" || !platformPush || !botStore || openingBot) return;
    const retire = () => {
      const view = botStore.coord.getSnapshot();
      const active = botStore.getSnapshot().active;
      if (store.getState().routes.at(-1) !== route || AppState.currentState !== "active" || !view?.online || view.busy || view.error || !active?.context
        || (active.activeThreadId ?? active.context.threadId) !== view.threadId || view.nodeId !== route.nodeId || view.botId !== route.botId
        || active.nodeId !== route.nodeId || active.botId !== route.botId) return;
      platformPush.retireReadEvents(active.context, view.threadId, view.goals.flatMap(row => row.events));
    };
    const unsubscribe = botStore.coord.subscribe(retire);
    const onResume = AppState.addEventListener("change", retire);
    retire();
    return () => { unsubscribe(); onResume.remove(); };
  }, [route, surfaceKind, platformPush, botStore, openingBot, store]);

  const receiptOpen = useRef<{ routes: typeof routes } | null>(null);
  const openDshReceipt = (receipt: BotDshDispatchReceipt, options?: { interactionKey?: string }) => {
    if (!platformAccount || !botStore || AppState.currentState !== "active") return;
    let isBotConnectionCurrent: () => boolean;
    if (route.name === "bot_chat") {
      const activeBot = botStore.getSnapshot().active;
      if (!activeBot?.context || activeBot.nodeId !== route.nodeId || activeBot.botId !== route.botId) return;
      const { context, activeThreadId } = activeBot;
      isBotConnectionCurrent = () => botStore.isCurrentDshConnection(context)
        && botStore.getSnapshot().active?.activeThreadId === activeThreadId;
    } else if (route.name === "bot_group_chat" && groupController) {
      const context = groupController.dshReceiptContext(route, receipt);
      if (!context) return;
      isBotConnectionCurrent = () => groupController.dshReceiptContext(route, receipt) === context;
    } else return;
    const registered = platformOverlay?.getApprovedRegistration();
    const registrationId = platformOverlay?.getReadyRegistrationId();
    const routesBefore = store.getState().routes;
    const generation = platformAccount.currentGeneration();
    const currentBot = () => store.getState().routes === routesBefore && routesBefore.at(-1) === route
      && AppState.currentState === "active" && platformGenerationMatches(generation, platformAccount.currentGeneration())
      && isBotConnectionCurrent();
    if (!currentBot() || receiptOpen.current?.routes === routesBefore) return;
    if (!business || !registrationId || registered?.registrationId !== registrationId) {
      platformOverlay?.refresh({ recover: true });
      Alert.alert("暂时无法连接工作台", "请在账号页确认手机已获准接入，再重试打开会话。", [
        { text: "关闭", style: "cancel" },
        { text: "查看账号", onPress: () => { if (currentBot()) store.getState().navigate({ name: "platform_account" }); } },
      ]);
      return;
    }
    const attempt = { routes: routesBefore };
    receiptOpen.current = attempt;
    const isCurrent = () => receiptOpen.current === attempt && currentBot()
      && platformOverlay?.getApprovedRegistration()?.registrationId === registered?.registrationId
      && platformOverlay?.getReadyRegistrationId() === registrationId;
    void openBotDshReceipt(business, receipt, registrationId, isCurrent, options).then(result => {
      if (result === "opened" && isCurrent()) {
        setNewSession(null);
        replaceRecovery(null);
        if (route.name === "bot_chat") store.getState().navigate({ name: "home" });
        else store.setState({ routes: [{ name: "home" }] });
      } else if ((result === "unavailable" || result === "stale") && currentBot()) {
        Alert.alert("无法打开工作台会话", "请在电脑管理中检查该电脑的连接和会话访问权限。", [
          { text: "关闭", style: "cancel" },
          { text: "电脑管理", onPress: () => { if (currentBot()) store.getState().navigate({ name: "computers" }); } },
        ]);
      }
    }).finally(() => { if (receiptOpen.current === attempt) receiptOpen.current = null; });
  };

  // CET-055: read a real deliverable by exact (hostId, sessionId, seq, index) over the existing
  // `file/stat` + `file/read` flow while staying on the original BotChatScreen card.
  const outcomeDraft = useRef<OutcomeDraft | null>(null);
  const [dispatchFileModal, setDispatchFileModal] = useState<{
    attempt: object;
    coord: OutcomeCoord & { outcome?: OutcomeRequest };
    opened?: OpenedOutcome;
    download?: OpenedOutcome["source"];
    loading: boolean;
    error: string | null;
    isCurrent: () => boolean;
    retry: () => Promise<void>;
  } | null>(null);
  const dispatchFileAttempt = useRef<object | null>(null);
  const outcomeSave = useRef<object | null>(null);
  useEffect(() => () => { outcomeSave.current = null; }, []);
  const openDshFile = (
    coord: OutcomeCoord & { outcome?: OutcomeRequest },
    isCallerCurrent: () => boolean,
    retry: () => Promise<void>,
  ) => {
    if (!platformAccount || !botStore || AppState.currentState !== "active" || route.name !== "bot_chat") return;
    if (coord.outcome && !coord.outcome.accept()) return;
    const activeBot = botStore.getSnapshot().active;
    if (!activeBot?.context || activeBot.nodeId !== route.nodeId || activeBot.botId !== route.botId) return;
    const { context, activeThreadId } = activeBot;
    const registered = platformOverlay?.getApprovedRegistration();
    const registrationId = platformOverlay?.getReadyRegistrationId();
    const routesBefore = store.getState().routes;
    const generation = platformAccount.currentGeneration();
    const currentBot = () => store.getState().routes === routesBefore && routesBefore.at(-1) === route
      && AppState.currentState === "active" && platformGenerationMatches(generation, platformAccount.currentGeneration())
      && botStore.isCurrentDshConnection(context)
      && botStore.getSnapshot().active?.activeThreadId === activeThreadId
      && isCallerCurrent() && (coord.outcome?.companion?.current() ?? true);
    if (!currentBot()) return;
    if (!business || !registrationId || registered?.registrationId !== registrationId) {
      platformOverlay?.refresh({ recover: true });
      Alert.alert("暂时无法读取文件", "请在账号页确认手机已获准接入，再重试打开交付文件。", [
        { text: "关闭", style: "cancel" },
        { text: "查看账号", onPress: () => { if (currentBot()) store.getState().navigate({ name: "platform_account" }); } },
      ]);
      return;
    }
    const attempt = {};
    outcomeSave.current = null;
    dispatchFileAttempt.current = attempt;
    const isCurrent = () => dispatchFileAttempt.current === attempt && currentBot()
      && platformOverlay?.getApprovedRegistration() === registered && platformOverlay.getReadyRegistrationId() === registrationId;
    setDispatchFileModal({ attempt, coord, loading: true, error: null, isCurrent, retry });
    void (async () => {
      let pin: OpenedOutcome["source"] | undefined;
      try {
        const opened = await openBotDshReceipt(business, {
          hostId: coord.hostId,
          hostName: coord.hostId,
          sessionId: coord.sessionId,
          workspaceName: coord.name,
        }, registrationId, isCurrent);
        if (!isCurrent()) {
          if (dispatchFileAttempt.current === attempt) business.closeFile();
          return;
        }
        if (opened !== "opened") {
          setDispatchFileModal(prev => prev && dispatchFileAttempt.current === attempt
            ? { ...prev, loading: false, error: opened === "stale" ? "会话状态已变化，请返回原卡重试" : "无法连接该电脑或访问会话" }
            : prev);
          return;
        }
        const selection = business.getSnapshot();
        if (selection.active?.hostId === coord.hostId && selection.sessionId === coord.sessionId) {
          previewSelection.current = { from: route, returnTo: routesBefore.at(-2), hostId: coord.hostId,
            bindingId: selection.active.bindingId, generation: selection.active.connectionGeneration, sessionId: coord.sessionId };
        }
        const request = coord.outcome;
        await business.readFile({ seq: coord.seq, index: coord.index }, "preview", request ? {
          current: isCurrent,
          checkSource: value => { pin = bindOutcome(request.entry, coord, value, request.versions.get(request.entry)); },
        } : undefined);
        if (!isCurrent()) {
          if (dispatchFileAttempt.current === attempt) {
            business.closeFile();
            setDispatchFileModal(null);
          }
          return;
        }
        let proof: OpenedOutcome | undefined;
        if (request) {
          const state = business.getSnapshot();
          const file = state.fileBytes;
          if (state.active?.hostId !== coord.hostId || state.sessionId !== coord.sessionId || !file) throw new Error("交付文件待核实");
          const source = bindOutcome(request.entry, coord, file, request.versions.get(request.entry));
          if (request.companion) await business.verifyFileVersion(request.companion.source);
          if (!isCurrent() || file !== business.getSnapshot().fileBytes) throw new Error("交付文件已变化");
          proof = { source, file, entry: request.entry, current: currentBot };
          request.remember(proof);
          if (request.revise && !request.historical && request.accept() && outcomeDraft.current?.(request.entry, source)) {
            request.dismiss();
            closeDispatchFile();
            return;
          }
        }
        setDispatchFileModal(prev => prev && dispatchFileAttempt.current === attempt
          ? { ...prev, loading: false, error: null, ...(proof && { opened: proof }) }
          : prev);
      } catch (err) {
        if (isCurrent()) {
          coord.outcome?.invalidate();
          const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
          const download = pin && (code === "file/preview-too-large" || code === "file/preview-unsupported") ? pin : undefined;
          setDispatchFileModal(prev => prev && dispatchFileAttempt.current === attempt
            ? { ...prev, loading: false, ...(download && { download }),
              error: download ? "此文件无法预览，可下载原文件" : err instanceof Error ? err.message : "读取交付文件失败" }
            : prev);
        }
      }
    })();
  };
  const closeDispatchFile = useCallback(() => {
    dispatchFileAttempt.current = null;
    business?.closeFile();
    setDispatchFileModal(null);
  }, [business]);
  const beginSave = () => {
    const entry = dispatchFileModal?.coord.outcome?.entry;
    const source = dispatchFileModal?.opened?.source ?? dispatchFileModal?.download;
    if (!entry || !source || !dispatchFileModal?.isCurrent() || !business || !botStore || !platformAccount || outcomeSave.current) return;
    const ticket = outcomeSave.current = {};
    const generation = platformAccount.currentGeneration();
    const registrationId = platformOverlay?.getReadyRegistrationId();
    const visible = () => outcomeSave.current === ticket && AppState.currentState === "active" && store.getState().routes === routes;
    const current = () => visible() && platformGenerationMatches(generation, platformAccount.currentGeneration()) && !!registrationId &&
      platformOverlay?.getReadyRegistrationId() === registrationId && platformOverlay.getApprovedRegistration()?.registrationId === registrationId;
    dispatchFileModal.coord.outcome?.cancel();
    closeDispatchFile();
    void saveOutcome(botStore, business, entry, source, current, pickOutcomeFolder).then(saved => {
      if (visible()) store.getState().showToast(saved ? "已保存到所选手机文件夹" : "已取消保存");
    }).catch(() => {
      if (visible()) store.getState().showToast("未保存文件，请核对原版本、权限和所选文件夹后重试", "warn");
    }).finally(() => { if (outcomeSave.current === ticket) outcomeSave.current = null; });
  };
  const watchFileAccess = useCallback((listener: () => void) => {
    if (!botStore || !dispatchFileModal) return () => {};
    const unsubscribeBot = botStore.subscribe(listener);
    const unsubscribeSpaces = botStore.spaces.subscribe(listener);
    const unsubscribeDispatch = botStore.privateDispatch.subscribe(listener);
    const unsubscribeWork = botStore.work?.subscribe(listener);
    return () => { unsubscribeBot(); unsubscribeSpaces(); unsubscribeDispatch(); unsubscribeWork?.(); };
  }, [botStore, dispatchFileModal]);
  const fileCurrent = useSyncExternalStore(watchFileAccess, () => dispatchFileModal?.isCurrent() ?? false);
  const fileAuthorized = fileCurrent && (!dispatchFileModal?.opened || !!businessState && !businessState.accessLost &&
    businessState.active?.hostId === dispatchFileModal.coord.hostId && businessState.sessionId === dispatchFileModal.coord.sessionId &&
    businessState.fileBytes === dispatchFileModal.opened.file);
  useEffect(() => {
    if (!dispatchFileModal || fileAuthorized || dispatchFileAttempt.current !== dispatchFileModal.attempt) return;
    dispatchFileModal.coord.outcome?.invalidate();
    if (!dispatchFileModal.opened || business?.getSnapshot().fileBytes === dispatchFileModal.opened.file) closeDispatchFile();
    else {
      dispatchFileAttempt.current = null;
      setDispatchFileModal(null);
    }
  }, [dispatchFileModal, fileAuthorized, closeDispatchFile, business]);

  const page = showSession ? "session" : route.name !== "home" ? route.name : homeVisible ? "home" : newSession ? "draft" : "session";
  const depth = route.name === "home" ? Number(!homeVisible) : routes.length - 1 + Number(showSession);
  return <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <PageTransition page={page} depth={depth}>
    <View style={{ flex: 1, display: homeVisible || taskListVisible ? "flex" : "none" }}
      accessibilityElementsHidden={!homeVisible && !taskListVisible} importantForAccessibility={homeVisible || taskListVisible ? "auto" : "no-hide-descendants"}>
      <PlatformHomeScreen visible={homeVisible} maintainConnection={route.name === "home" || route.name === "forge_list" || route.name === "forge_detail" || route.name === "task_list"}
        taskList={taskList && { ...taskList, visible: taskListVisible, onBack: back }}
        recoveryHostId={cachedChat?.hostId ?? null} retryRecovery={retryRecovery} onConnectionStatus={setConnectionStatus}
        onOpenCachedSession={openCachedSession} onNewSession={setNewSession} />
    </View>
    {route.name === "home" && business && businessState && newSession &&
      <NewSessionScreen key={newSessionDraftKey(newSession)} target={newSession} computerTitle={computerTitle} business={business} state={businessState}
        onChangeTarget={setNewSession} onBusyChange={busy => { draftBusy.current = busy; }} onClose={() => setNewSession(null)} />}
    {showSession && business && businessState?.active && selected !== null &&
      <PlatformChatScreen key={`${JSON.stringify(businessState.active)}:${selected}`} business={business} state={businessState}
        reader={reader} sessionId={selected} computerTitle={computerTitle} onBack={closeChat} />}
    {cachedChat && <PlatformCachedChatScreen key={`${cachedChat.bindingId}:${cachedChat.sessionId}`}
      reader={reader} draftText={draftText} setDraftText={text => {
        if (recoveryRef.current === cachedChat) setOfflineDraft(text ? { target: cachedChat, epoch: cachedHostScope?.registrationEpoch, text } : null);
      }}
      sessionId={cachedChat.sessionId} scope={cachedHostScope?.scope ?? null} registrationEpoch={cachedHostScope?.registrationEpoch}
      title={cachedRow?.title || cachedChat.sessionId}
      computer={computerTitle || cachedHost?.displayName || "电脑"} workspace={cachedWorkspace} history={history}
      status={cachedChatStatus} onBack={closeChat} onRetry={retryChat} />}
    {route.name === "platform_account" && platformAccount &&
      <PlatformAccountScreen client={platformAccount} overlay={platformOverlay} clipboard={pluginClipboard} onBack={back} />}
    {routes.some(item => item.name === "computers") &&
      <View style={{ flex: 1, display: route.name === "computers" ? "flex" : "none" }}
        importantForAccessibility={route.name === "computers" ? "auto" : "no-hide-descendants"}>
        <PlatformComputersScreen />
      </View>}
    {route.name === "computer_detail" && <PlatformComputerDetailScreen key={route.hostId} hostId={route.hostId} />}
    {route.name === "forge_list" && business && (
      <ForgeListScreen
        business={business}
        initialTab={route.initialTab}
        onBack={back}
        onOpenDetail={(url) => store.getState().navigate({ name: "forge_detail", url, returnTo: "forge_list" })}
      />
    )}
    {route.name === "forge_detail" && business && (
      <ForgeDetailScreen
        key={route.url}
        business={business}
        url={route.url}
        returnTo={route.returnTo}
        initialTab={route.initialTab}
        onBack={back}
        onOpenSession={(sessionId) => {
          store.setState({ routes: [{ name: "home" }] });
          void business.openHistory(sessionId).catch(() => {
            store.getState().showToast("暂时无法打开目标会话", "warn");
          });
        }}
      />
    )}
    {route.name === "platform_nas" && business && <PlatformNasScreen route={route} business={business} />}
    {route.name === "settings" && <SettingsScreen />}
    {route.name === "settings_notifications" && <SettingsNotificationsScreen />}
    {route.name === "settings_webhooks" && <WebhookSettingsScreen key={route.hostId ?? "all"} initialHostId={route.hostId} />}
    {route.name === "settings_appearance" && <SettingsAppearanceScreen />}
    {route.name === "settings_about" && <SettingsAboutScreen />}
    {route.name === "device_control" && <DeviceControlScreen />}
    {route.name === "local_assistant" && <LocalAssistantScreen />}
    {route.name === "bot_create" && botStore && platformAccount && routeScope === botScope && (() => {
      const generation = platformAccount.currentGeneration();
      const routeGroups = groupController && route.groupScope !== undefined && route.groupScope === groupScope ? groupController : undefined;
      return <CreatePersonalBotScreen key={route.personalScope ?? "none"} store={botStore} scope={route.personalScope} onBack={back}
        isCurrent={() => store.getState().routes.at(-1) === route && platformGenerationMatches(generation, platformAccount.currentGeneration())}
        groupController={routeGroups}
        onGroupAction={action => {
          // Replace the chooser so leaving or finishing the group flow returns to home, not back to「群聊」.
          const routes = store.getState().routes;
          const snapshot = routeGroups?.getSnapshot();
          if (routes.at(-1) !== route || route.groupScope === undefined || snapshot?.scope !== route.groupScope) return;
          const options = botCreateOptions(null, snapshot);
          if (!(action === "join" ? options.joinShared : action === "shared" ? options.sharedGroup : options.personalGroup)) return;
          const next = action === "join" ? { name: "bot_group_join" as const, groupScope: route.groupScope }
            : { name: "bot_group_create" as const, groupScope: route.groupScope, ...(action === "shared" ? { shared: true as const } : {}) };
          store.setState({ routes: [...routes.slice(0, -1), next] });
        }}
        onAccepted={item => {
          const routes = store.getState().routes;
          const personalScope = route.personalScope;
          if (routes.at(-1) !== route || personalScope === null || botStore.getSnapshot().personal.scope !== personalScope
            || !platformGenerationMatches(generation, platformAccount.currentGeneration())) return;
          store.setState({ routes: [...routes.slice(0, -1), {
            name: "bot_chat", nodeId: item.nodeId, botId: item.botId, personalScope,
          }] });
        }} />;
    })()}
    {route.name === "bot_account_library" && botAccountLibrary && routeScope === botScope &&
      <BotAccountLibraryScreen key={route.personalScope} library={botAccountLibrary} scope={route.personalScope} onBack={back} />}
    {botRoute && (botRoute.personalScope === undefined || botRoute.personalScope === botScope) &&
      <View style={botRoute === route ? { flex: 1, display: openingBot?.routes === routes && !locating ? "none" : "flex" }
        : [StyleSheet.absoluteFill, { opacity: 0 }]} pointerEvents={botRoute === route ? "auto" : "none"}
        accessibilityElementsHidden={botRoute !== route} importantForAccessibility={botRoute === route ? "auto" : "no-hide-descendants"}>
        <OutcomeDraftContext.Provider value={outcomeDraft}>
        <BotChatScreen key={`${botRoute.nodeId}:${botRoute.botId}`} nodeId={botRoute.nodeId} botId={botRoute.botId} personalScope={botRoute.personalScope}
          initialSettings={botRoute.initialSettings} covered={botRoute !== route}
          onOpenWorkBot={(nodeId, botId) => {
            const current = store.getState().routes;
            if (current.at(-1) === botRoute && botScope !== null && botStore?.getSnapshot().personal.scope === botScope) {
              store.setState({ routes: [...current.slice(0, -1), { name: 'bot_chat', nodeId, botId, personalScope: botScope }] });
            }
          }}
          onShowChat={() => {
            const current = store.getState().routes;
            if (botRoute.initialSettings && current.at(-1) === botRoute
              && (botRoute.personalScope === undefined || botRoute.personalScope === botStore?.getSnapshot().personal.scope)) {
              store.setState({ routes: [...current.slice(0, -1), { ...botRoute, initialSettings: false }] });
            }
          }}
          approvalNavigation={openingBot?.routes === routes && openingBot.sequence === locating?.sequence ? locating : undefined}
          onOpenDshReceipt={openDshReceipt}
          onOpenDshFile={openDshFile} />
        {dispatchFileModal && fileAuthorized && business && businessState && (() => {
          const matchedSession = businessState.active?.hostId === dispatchFileModal.coord.hostId
            && businessState.sessionId === dispatchFileModal.coord.sessionId;
          const ready = matchedSession && !dispatchFileModal.loading && !dispatchFileModal.error;
          const fileBytes = ready ? businessState.fileBytes : null;
          const textPreview = ready ? businessState.preview : null;
          const { opened, coord } = dispatchFileModal;
          if (opened && coord.outcome && botStore) {
            if (fileBytes !== opened.file) return null;
            return <OutcomePreview key={opened.source.key} store={botStore} business={business}
              request={coord.outcome} opened={opened} clipboard={store.getState().deps.pluginClipboard} onSave={beginSave}
              current={dispatchFileModal.isCurrent} onClose={() => { coord.outcome?.cancel(); closeDispatchFile(); }} />;
          }
          return (
            <DeliverablePreviewModal
              visible
              title={fileBytes?.name ?? textPreview?.name ?? dispatchFileModal.coord.name}
              subtitle={fileBytes ? `${fileBytes.mode.toUpperCase()} · ${fileBytes.byteLength ?? fileBytes.bytes.byteLength} B`
                : textPreview ? "交付文件" : "文件声明"}
              file={fileBytes}
              textPreview={textPreview}
              loading={dispatchFileModal.loading && !dispatchFileModal.error}
              error={dispatchFileModal.error ? { message: dispatchFileModal.error, retry: !dispatchFileModal.download, download: !!dispatchFileModal.download } : null}
              onDownloadOriginal={dispatchFileModal.download ? beginSave : undefined}
              loadResources={ready && businessState.caps.includes("file/resource")
                ? async paths => dispatchFileModal.isCurrent() ? business.readPreviewResources(paths) : {}
                : undefined}
              onRetry={() => {
                if (!dispatchFileModal.isCurrent()) return;
                closeDispatchFile();
                void dispatchFileModal.retry();
              }}
              onClose={() => { coord.outcome?.cancel(); closeDispatchFile(); }}
            />
          );
        })()}
        </OutcomeDraftContext.Provider>
      </View>}
    {openingBot?.routes === routes && !locating && <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>等待连接并核对原话题…</Text>
      <ToastHost bottomOffset={insets.bottom + 24} />
    </View>}
    {(route.name === "bot_group_create" || route.name === "bot_group_join") && groupController && route.groupScope === groupScope && (() => {
      const enter = (target: BotGroupTarget) => {
        const current = store.getState().routes;
        if (current.at(-1) !== route || groupController.getSnapshot().scope !== route.groupScope) return;
        store.setState({ routes: [...current.slice(0, -1), { name: "bot_group_chat", ...target, groupScope: route.groupScope }] });
      };
      if (route.name === "bot_group_join") return <BotSharedGroupJoinScreen groupController={groupController} onClose={back} onEntered={enter} />;
      return route.shared ? <BotSharedGroupCreateScreen groupController={groupController} onClose={back} onEntered={enter} />
        : <BotGroupCreateScreen groupController={groupController} onClose={back} onCreated={enter} />;
    })()}
    {activeGroupRoute && groupController && !sharedGroupRetired && <View style={{ flex: 1, display: route === activeGroupRoute ? "flex" : "none" }}
      importantForAccessibility={route === activeGroupRoute ? "auto" : "no-hide-descendants"}>
      <BotGroupChatScreen key={`${activeGroupRoute.nodeId}:${activeGroupRoute.groupId}`} groupController={groupController}
        target={activeGroupRoute} onBack={back} onOpenDshReceipt={openDshReceipt}
        onSettings={() => store.getState().navigate({ ...activeGroupRoute, name: "bot_group_settings" })} />
    </View>}
    {groupSettings && groupController && !sharedGroupRetired && <View style={{ flex: 1, display: route === groupSettings ? "flex" : "none" }}
      importantForAccessibility={route === groupSettings ? "auto" : "no-hide-descendants"}>
      {groupSettings.shared ? <BotSharedGroupSettingsScreen groupController={groupController} onClose={back}
        onOpenMemory={() => store.getState().navigate({ ...groupSettings, name: "bot_group_memory" })}
        onOpenInvites={() => store.getState().navigate({ ...groupSettings, name: "bot_group_invites" })} />
        : <BotGroupSettingsScreen groupController={groupController} onClose={back}
          onOpenMemory={() => store.getState().navigate({ ...groupSettings, name: "bot_group_memory" })}
          onDeleted={() => {
            const current = store.getState().routes;
            if (current.at(-1) !== groupSettings) return;
            store.setState({ routes: current.filter(item => !("groupScope" in item)) });
          }} />}
    </View>}
    {route.name === "bot_group_memory" && groupController && route.groupScope === groupScope && !sharedGroupRetired &&
      <BotGroupMemoryScreen groupController={groupController} onClose={back} />}
    {route.name === "bot_group_invites" && groupController && route.groupScope === groupScope && !sharedGroupRetired &&
      <BotSharedGroupInvitesScreen groupController={groupController} onClose={back} />}
    </PageTransition>
    <NotificationBannerHost onPress={handleBannerPress} />
  </View>;
}
