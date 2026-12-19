import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, BackHandler, Text, View } from "react-native";
import type { BotDshDispatchReceipt, BotPushResolveResponse } from "@dsh-mobile/protocol";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { newSessionDraftKey, type NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import { NewSessionScreen } from "./NewSessionScreen.tsx";
import { PageTransition } from "../ui/codex/PageTransition.tsx";
import { useCodexColors } from "../ui/codex/tokens.ts";
import { PlatformChatScreen } from "./PlatformChatScreen.tsx";
import { PlatformCachedChatScreen, type SessionRecoveryStatus } from "./PlatformCachedChatScreen.tsx";
import { PlatformHomeScreen } from "./PlatformHomeScreen.tsx";
import { PlatformNasScreen } from "./PlatformNasScreen.tsx";
import { BotChatScreen } from "./BotChatScreen.tsx";
import { BotGroupChatScreen } from "./BotGroupChatScreen.tsx";
import { BotGroupCreateScreen, BotGroupSettingsScreen } from "./BotGroupSettingsScreen.tsx";
import { BotSharedGroupCreateScreen, BotSharedGroupInvitesScreen, BotSharedGroupJoinScreen, BotSharedGroupSettingsScreen } from "./BotSharedGroupScreens.tsx";
import type { BotGroupTarget } from "../store/bot-group-store.ts";
import { BotGroupMemoryScreen } from "./BotMemoryScreen.tsx";
import { BotAccountLibraryScreen } from "./BotAccountLibraryScreen.tsx";
import { CreatePersonalBotScreen } from "./CreatePersonalBotScreen.tsx";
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


export function AppNavigator() {
  const colors = useCodexColors();
  const store = useAppStoreApi();
  const routes = useAppStore((state) => state.routes);
  const route = routes[routes.length - 1] ?? { name: "home" as const };
  const { platformBusiness: business, platformAccount, platformOverlay, platformComputers, platformRecent: recent,
    platformPush, pluginClipboard, observePlatformNotificationTaps, botStore, botAccountLibrary } = useAppStore(state => state.deps);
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
  }, [business, replaceRecovery]);

  const login = platformAccount?.getAuthorizedSession();
  const active = !newSession ? businessState?.active ?? null : null;
  const selected = active ? businessState?.sessionId ?? null : null;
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
  const liveChat = selected !== null && (!matchesSelection || businessState?.history !== null) && !readyWithDraft;
  const cachedChat = recovering && !liveChat ? recovering : null;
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
  const cachedChatStatus = readyWithDraft ? "draft" : recoveryFailed ? "failed" : connectionStatus;

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const state = store.getState();
      const before = state.routes;
      if (before.at(-1)?.name === "platform_nas") return false;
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

  useEffect(() => {
    if (!business) return;
    let revision = 0;
    const open = (run: (current: () => boolean) => Promise<ReturnType<NonNullable<typeof business>["getSnapshot"]>["active"] | undefined>, authorized = () => true) => {
      if (draftBusy.current) return;
      const attempt = ++revision;
      const routesBefore = store.getState().routes;
      const current = () => revision === attempt && store.getState().routes === routesBefore && AppState.currentState === "active" && authorized();
      void run(current).then(active => {
        if (!current()) return;
        if (!active) Alert.alert("无法打开提醒", "提醒已过期，或当前无法访问该会话。");
        else {
          setNewSession(null);
          store.setState({ routes: [{ name: "home" }] });
        }
      });
    };
    const stopOnline = observePlatformNotificationTaps?.(target => open(current => business.openFromNotification(target, current)));
    const stopPush = platformPush?.observeOpens((target, authorized) => {
      const registration = platformComputers?.getRegistration();
      if (registration) open(current => business.openResolvedPush(target, registration.registrationId, current), authorized);
    }, () => Alert.alert("无法打开提醒", "提醒已过期，或当前无法访问该会话。"));
    return () => { revision++; stopOnline?.(); stopPush?.(); };
  }, [business, observePlatformNotificationTaps, platformComputers, platformPush, store]);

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

  const [openingBot, setOpeningBot] = useState<{ target: BotPushResolveResponse; authorized: () => boolean; routes: typeof routes } | null>(null);
  useEffect(() => {
    if (!platformPush || !botStore) return;
    return platformPush.observeBotOpens((target, authorized) => {
      if (draftBusy.current || AppState.currentState !== "active" || !authorized()) return;
      setNewSession(null);
      const next: typeof routes = [{ name: "home" }, { name: "bot_chat", nodeId: target.nodeId, botId: target.botId }];
      setOpeningBot({ target, authorized, routes: next });
      store.setState({ routes: next });
    }, () => Alert.alert("无法打开提醒", "该 Bot 提醒已过期，或当前无法访问该 Bot。"),
    () => !draftBusy.current && AppState.currentState === "active");
  }, [platformPush, botStore, store]);

  useEffect(() => {
    if (!openingBot || !botStore) return;
    if (openingBot.routes !== routes) { setOpeningBot(null); return; }
    const { target, authorized } = openingBot;
    let stopped = false;
    let reading = false;
    const current = () => !stopped && store.getState().routes === routes && authorized() && AppState.currentState === "active";
    const finish = (ok: boolean) => {
      if (stopped || store.getState().routes !== routes) return;
      if (!ok || !current()) {
        back();
        if (AppState.currentState === "active") Alert.alert("无法打开提醒", "提醒已过期，或无法核实原话题。请重新连接后查看。");
      }
      stopped = true;
      setOpeningBot(null);
    };
    const check = () => {
      if (!current()) return finish(false);
      const active = botStore.getSnapshot().active;
      if (!active || active.nodeId !== target.nodeId || active.botId !== target.botId || reading) return;
      if (active.revokedReason) return finish(false);
      if (active.connectionState !== "connected" || !active.context || active.offlineReadOnly) return;
      const ctx = active.context;
      if (!platformPush?.canReadBotOpen(target, ctx)) return finish(false);
      reading = true;
      const sameConnection = () => current() && platformPush.canReadBotOpen(target, ctx);
      void botStore.refreshPushThread(target.threadId, sameConnection).then(ok => finish(ok && sameConnection()), () => finish(false));
    };
    const unsubscribe = botStore.subscribe(check);
    const timer = setTimeout(() => finish(false), Math.max(0, target.expiresAt - Date.now()));
    check();
    return () => { stopped = true; clearTimeout(timer); unsubscribe(); };
  }, [openingBot, routes, botStore, platformPush, store, back]);

  useEffect(() => {
    if (route.name !== "bot_chat" || !platformPush || !botStore || openingBot) return;
    const retire = () => {
      const view = botStore.coord.getSnapshot();
      const active = botStore.getSnapshot().active;
      if (AppState.currentState !== "active" || !view?.online || view.busy || view.error || !active?.context
        || (active.activeThreadId ?? active.context.threadId) !== view.threadId || view.nodeId !== route.nodeId || view.botId !== route.botId
        || active.nodeId !== route.nodeId || active.botId !== route.botId) return;
      platformPush.retireReadEvents(active.context, view.threadId, view.goals.flatMap(row => row.events));
    };
    const unsubscribe = botStore.coord.subscribe(retire);
    const onResume = AppState.addEventListener("change", retire);
    retire();
    return () => { unsubscribe(); onResume.remove(); };
  }, [route, platformPush, botStore, openingBot]);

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
      && platformOverlay?.getApprovedRegistration() === registered && platformOverlay.getReadyRegistrationId() === registrationId;
    void openBotDshReceipt(business, receipt, registrationId, isCurrent, options).then(result => {
      if (result === "opened" && isCurrent()) {
        setNewSession(null);
        replaceRecovery(null);
        store.setState({ routes: [{ name: "home" }] });
      } else if (result === "unavailable" && isCurrent()) {
        Alert.alert("无法打开工作台会话", "请在电脑管理中检查该电脑的连接和会话访问权限。", [
          { text: "关闭", style: "cancel" },
          { text: "电脑管理", onPress: () => { if (currentBot()) store.getState().navigate({ name: "computers" }); } },
        ]);
      }
    }).finally(() => { if (receiptOpen.current === attempt) receiptOpen.current = null; });
  };

  const page = route.name !== "home" ? route.name : homeVisible ? "home" : newSession ? "draft" : "session";
  const depth = route.name === "home" ? Number(!homeVisible) : routes.length - 1;
  return <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <PageTransition page={page} depth={depth}>
    <View style={{ flex: 1, display: homeVisible ? "flex" : "none" }}
      accessibilityElementsHidden={!homeVisible} importantForAccessibility={homeVisible ? "auto" : "no-hide-descendants"}>
      <PlatformHomeScreen visible={homeVisible} maintainConnection={route.name === "home"}
        recoveryHostId={cachedChat?.hostId ?? null} retryRecovery={retryRecovery} onConnectionStatus={setConnectionStatus}
        onOpenCachedSession={openCachedSession} onNewSession={setNewSession} />
    </View>
    {route.name === "home" && business && businessState && newSession &&
      <NewSessionScreen key={newSessionDraftKey(newSession)} target={newSession} computerTitle={computerTitle} business={business} state={businessState}
        onChangeTarget={setNewSession} onBusyChange={busy => { draftBusy.current = busy; }} onClose={() => setNewSession(null)} />}
    {route.name === "home" && liveChat && business && businessState?.active && selected !== null &&
      <PlatformChatScreen key={`${JSON.stringify(businessState.active)}:${selected}`} business={business} state={businessState}
        sessionId={selected} computerTitle={computerTitle} onBack={closeChat} />}
    {cachedChat && <PlatformCachedChatScreen key={`${cachedChat.bindingId}:${cachedChat.sessionId}`}
      draftText={draftText} setDraftText={text => {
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
        groupController={routeGroups}
        onGroupAction={action => {
          // Replace the chooser so leaving or finishing the group flow returns to home, not back to「群聊」.
          const routes = store.getState().routes;
          const snapshot = routeGroups?.getSnapshot();
          if (routes.at(-1) !== route || route.groupScope === undefined || snapshot?.scope !== route.groupScope) return;
          if (action === "join" && !snapshot.canJoinShared) return;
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
    {route.name === "bot_chat" && (routeScope === undefined || routeScope === botScope) &&
      <View style={{ flex: 1, display: openingBot?.routes === routes ? "none" : "flex" }}>
        <BotChatScreen key={`${route.nodeId}:${route.botId}`} nodeId={route.nodeId} botId={route.botId} personalScope={route.personalScope}
          onOpenDshReceipt={openDshReceipt} />
      </View>}
    {openingBot?.routes === routes && <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>等待连接并核对原话题…</Text>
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
  </View>;
}
