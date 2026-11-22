import type { ReactNode } from "react";
import { StatusBar } from "expo-status-bar";
import { Image, KeyboardAvoidingView, Platform, ScrollView, StatusBar as NativeStatusBar, Text, View } from "react-native";
import whaleMaid from "../../assets/brand/whale-maid.png";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { text } from "./codex/Primitives.tsx";
import { codexColors, metrics } from "./codex/tokens.ts";

export function PlatformEntryPage({ title, children }: { title: string; children: ReactNode }) {
  const { resolvedScheme } = useTheme();
  const colors = codexColors(resolvedScheme);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={resolvedScheme === "dark" ? "light" : "dark"} />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: metrics.space.xxl,
          paddingTop: (NativeStatusBar.currentHeight ?? 0) + metrics.space.xl,
          paddingBottom: metrics.space.xxl + metrics.space.lg,
        }}
      >
        <View style={{ width: "100%", maxWidth: 420, gap: metrics.space.xxl }}>
          <View style={{ gap: metrics.space.lg }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <View style={{
                width: 48, height: 48, borderRadius: metrics.radius.card, borderWidth: 1,
                borderColor: colors.border, backgroundColor: colors.bgElevated, alignItems: "center", justifyContent: "center",
              }}>
                <Image source={whaleMaid} accessible={false} resizeMode="contain" style={{ width: 36, height: 36 }} />
              </View>
              <Text style={text(metrics.font.header, { color: colors.text, weight: "600", flexShrink: 1 })}>Cetus</Text>
            </View>
            <Text accessibilityRole="header" style={text(28, { color: colors.text, weight: "700" })}>{title}</Text>
          </View>
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
