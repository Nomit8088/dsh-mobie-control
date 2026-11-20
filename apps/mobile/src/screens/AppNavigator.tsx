/**
 * AppNavigator: the custom lightweight navigation stack (no expo-router).
 * Renders the top route of `store.routes`; Android hardware back pops the
 * stack. The managed shell has only the platform home, its detail pages and
 * settings, so there is no chat session to close on back.
 */
import { useEffect } from "react";
import { ActivityIndicator, BackHandler, Text, View } from "react-native";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton } from "../ui/neu/buttons.tsx";
import { NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { PlatformHomeScreen } from "./PlatformHomeScreen.tsx";
import { LocalAssistantScreen } from "./LocalAssistantScreen.tsx";
import { DeviceControlScreen } from "./DeviceControlScreen.tsx";
import { SettingsScreen } from "./SettingsScreen.tsx";

export function AppNavigator() {
  const { tokens } = useTheme();
  const store = useAppStoreApi();
  const ready = useAppStore((state) => state.ready);
  const bootError = useAppStore((state) => state.bootError);
  const routes = useAppStore((state) => state.routes);
  const route = routes[routes.length - 1] ?? { name: "home" as const };

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const state = store.getState();
      const before = state.routes;
      if (before.length > 1) state.back();
      // Only claim the key when it actually did something. Returning `true` for
      // a no-op back press is indistinguishable from a frozen UI ("按了没反应"),
      // so a press that changed nothing is handed back to the system instead.
      return store.getState().routes !== before;
    });
    return () => subscription.remove();
  }, [store]);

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

  switch (route.name) {
    case "settings": return <SettingsScreen />;
    case "device_control": return <DeviceControlScreen />;
    case "local_assistant": return <LocalAssistantScreen />;
    default: return <PlatformHomeScreen />;
  }
}
