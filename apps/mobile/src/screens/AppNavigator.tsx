import { useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, BackHandler, Text, View } from "react-native";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessState } from "../store/platform-business.ts";
import { textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton } from "../ui/neu/buttons.tsx";
import { NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { PlatformChatScreen } from "./PlatformChatScreen.tsx";
import { PlatformHomeScreen } from "./PlatformHomeScreen.tsx";
import { LocalAssistantScreen } from "./LocalAssistantScreen.tsx";
import { DeviceControlScreen } from "./DeviceControlScreen.tsx";
import { SettingsScreen } from "./SettingsScreen.tsx";

const noBusinessSubscription = () => () => {};
const noBusinessState = () => null;

export function AppNavigator() {
  const { tokens } = useTheme();
  const store = useAppStoreApi();
  const ready = useAppStore((state) => state.ready);
  const bootError = useAppStore((state) => state.bootError);
  const routes = useAppStore((state) => state.routes);
  const route = routes[routes.length - 1] ?? { name: "home" as const };
  const business = useAppStore(state => state.deps.platformBusiness);
  const businessState = useSyncExternalStore(business?.subscribe ?? noBusinessSubscription, business?.getSnapshot ?? noBusinessState);
  const [draftOwner, setDraftOwner] = useState<PlatformBusinessState["active"]>(null);
  const selected = businessState?.active && businessState.active !== draftOwner ? businessState.sessionId : null;
  const homeVisible = route.name === "home" && selected === null;

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const state = store.getState();
      const before = state.routes;
      if (before.length > 1) {
        state.back();
        return store.getState().routes !== before;
      }
      if (!business || business.getSnapshot().sessionId === null) return false;
      business.closeSelection();
      return true;
    });
    return () => subscription.remove();
  }, [business, store]);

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
      <PlatformHomeScreen visible={homeVisible} onDraftOwnerChange={setDraftOwner} />
    </View>
    {route.name === "home" && business && businessState?.active && selected !== null &&
      <PlatformChatScreen key={`${JSON.stringify(businessState.active)}:${selected}`} business={business} state={businessState}
        sessionId={selected} onBack={() => business.closeSelection()} />}
    {route.name === "settings" && <SettingsScreen />}
    {route.name === "device_control" && <DeviceControlScreen />}
    {route.name === "local_assistant" && <LocalAssistantScreen />}
  </View>;
}
