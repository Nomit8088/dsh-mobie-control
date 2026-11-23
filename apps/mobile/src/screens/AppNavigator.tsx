import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, AppState, BackHandler, Text, View } from "react-native";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { newSessionDraftKey, type NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import { NewSessionScreen } from "./NewSessionScreen.tsx";
import { textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton } from "../ui/neu/buttons.tsx";
import { NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { PlatformChatScreen } from "./PlatformChatScreen.tsx";
import { PlatformHomeScreen } from "./PlatformHomeScreen.tsx";
import { LocalAssistantScreen } from "./LocalAssistantScreen.tsx";
import { DeviceControlScreen } from "./DeviceControlScreen.tsx";
import { SettingsAboutScreen, SettingsAppearanceScreen, SettingsNotificationsScreen, SettingsScreen } from "./SettingsScreen.tsx";
import { PlatformAccountScreen } from "./PlatformAccountScreen.tsx";
import { PlatformComputersScreen, PlatformComputerDetailScreen } from "./PlatformComputersScreen.tsx";
import { computerPresentation, emptyComputers, noComputersSubscription } from "../store/platform-computers.ts";

const noBusinessSubscription = () => () => {};
const noBusinessState = () => null;

export function AppNavigator() {
  const { tokens } = useTheme();
  const store = useAppStoreApi();
  const ready = useAppStore((state) => state.ready);
  const bootError = useAppStore((state) => state.bootError);
  const routes = useAppStore((state) => state.routes);
  const route = routes[routes.length - 1] ?? { name: "home" as const };
  const { platformBusiness: business, platformAccount, platformOverlay, platformComputers, platformPush, pluginClipboard, observePlatformNotificationTaps } = useAppStore(state => state.deps);
  const back = useAppStore(state => state.back);
  const businessState = useSyncExternalStore(business?.subscribe ?? noBusinessSubscription, business?.getSnapshot ?? noBusinessState);
  const [newSession, setNewSession] = useState<NewSessionDraftTarget | null>(null);
  const draftBusy = useRef(false);
  const visibleHost = newSession?.scope.hostId ?? businessState?.active?.hostId;
  const computerTitle = useSyncExternalStore(platformComputers?.subscribe ?? noComputersSubscription, () => visibleHost
    ? computerPresentation(platformComputers?.getSnapshot() ?? emptyComputers(), visibleHost, newSession?.hostLabel ?? businessState?.hostLabel).title
    : undefined);
  const selected = !newSession && businessState?.active ? businessState.sessionId : null;
  const homeVisible = route.name === "home" && selected === null && newSession === null;
  const keepHomeConnected = homeVisible || (route.name === "home" && newSession !== null);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const state = store.getState();
      const before = state.routes;
      if (before.length > 1) {
        state.back();
        return store.getState().routes !== before;
      }
      if (newSession !== null) {
        if (!draftBusy.current) setNewSession(null);
        return true;
      }
      if (!business || business.getSnapshot().sessionId === null) return false;
      business.closeSelection();
      return true;
    });
    return () => subscription.remove();
  }, [business, newSession, store]);

  useEffect(() => {
    if (!ready || !business) return;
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
  }, [business, observePlatformNotificationTaps, platformComputers, platformPush, ready, store]);

  if (!ready) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: tokens.colors.bg, gap: tokens.space.x3 }}>
        <ActivityIndicator color={tokens.colors.accent} />
        <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted })}>正在读取应用设置…</Text>
      </View>
    );
  }

  if (bootError !== undefined) {
    return (
      <View style={{ flex: 1, backgroundColor: tokens.colors.bg, padding: tokens.space.x5, justifyContent: "center" }}>
        <NeuCard style={{ gap: tokens.space.x3 }}>
          <Text style={textStyle(tokens, "lg", { fontWeight: tokens.font.weightSemibold })}>初始化失败</Text>
          <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted })}>{bootError}</Text>
          <NeuHintText>
            请重试以重新读取本机数据。
          </NeuHintText>
          <NeuButton variant="primary" onPress={() => void store.getState().init()} accessibilityLabel="重试初始化">
            重试
          </NeuButton>
        </NeuCard>
      </View>
    );
  }

  return <View style={{ flex: 1, backgroundColor: tokens.colors.bg }}>
    <View style={{ flex: 1, display: homeVisible ? "flex" : "none" }}
      accessibilityElementsHidden={!homeVisible} importantForAccessibility={homeVisible ? "auto" : "no-hide-descendants"}>
      <PlatformHomeScreen visible={keepHomeConnected} onNewSession={setNewSession} />
    </View>
    {route.name === "home" && business && businessState && newSession &&
      <NewSessionScreen key={newSessionDraftKey(newSession)} target={newSession} computerTitle={computerTitle} business={business} state={businessState}
        onChangeTarget={setNewSession} onBusyChange={busy => { draftBusy.current = busy; }} onClose={() => setNewSession(null)} />}
    {route.name === "home" && business && businessState?.active && selected !== null &&
      <PlatformChatScreen key={`${JSON.stringify(businessState.active)}:${selected}`} business={business} state={businessState}
        sessionId={selected} computerTitle={computerTitle} onBack={() => business.closeSelection()} />}
    {route.name === "platform_account" && platformAccount &&
      <PlatformAccountScreen client={platformAccount} overlay={platformOverlay} clipboard={pluginClipboard} onBack={back} />}
    {routes.some(item => item.name === "computers") &&
      <View style={{ flex: 1, display: route.name === "computers" ? "flex" : "none" }}
        importantForAccessibility={route.name === "computers" ? "auto" : "no-hide-descendants"}>
        <PlatformComputersScreen />
      </View>}
    {route.name === "computer_detail" && <PlatformComputerDetailScreen key={route.hostId} hostId={route.hostId} />}
    {route.name === "settings" && <SettingsScreen />}
    {route.name === "settings_notifications" && <SettingsNotificationsScreen />}
    {route.name === "settings_appearance" && <SettingsAppearanceScreen />}
    {route.name === "settings_about" && <SettingsAboutScreen />}
    {route.name === "device_control" && <DeviceControlScreen />}
    {route.name === "local_assistant" && <LocalAssistantScreen />}
  </View>;
}
