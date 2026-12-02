import type { ReactNode } from "react";
import { StatusBar } from "expo-status-bar";
import { Image, KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import whaleMaid from "../../assets/brand/whale-maid.png";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { text } from "./codex/Primitives.tsx";
import { codexColors, metrics, useCodexFonts, useCodexFontScale } from "./codex/tokens.ts";
import { useScreenInsets } from "./hooks/useScreenInsets.ts";

export function PlatformEntryPage({ title, children }: { title: string; children: ReactNode }) {
  const { resolvedScheme } = useTheme();
  const colors = codexColors(resolvedScheme);
  const fonts = useCodexFonts();
  const fontScale = useCodexFontScale();
  const insets = useScreenInsets();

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
          paddingLeft: Math.max(metrics.space.xxl, insets.left + metrics.space.lg),
          paddingRight: Math.max(metrics.space.xxl, insets.right + metrics.space.lg),
          paddingTop: insets.top + metrics.space.xl,
          paddingBottom: insets.bottom + metrics.space.xxl + metrics.space.lg,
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
              <Text style={text(fonts.header, { color: colors.text, weight: "600", flexShrink: 1 })}>Cetus</Text>
            </View>
            <Text accessibilityRole="header" style={text(Math.round(28 * fontScale * 2) / 2, { color: colors.text, weight: "700" })}>{title}</Text>
          </View>
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
