import { Pressable, ScrollView, StatusBar, Text, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { FontScaleName, ThemeMode } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuSegmented, NeuSwitch } from "../ui/neu/controls.tsx";
import { ChevronLeftIcon, ChevronRightIcon } from "../ui/codex/icons.tsx";
import { AgentPresetSettings } from "../ui/codex/AgentPresetSettings.tsx";
import { Card, text } from "../ui/codex/Primitives.tsx";
import { DeviceToolsCard } from "../ui/codex/DeviceToolsCard.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { AppUpdateCard } from "../update/AppUpdateCard.tsx";
import { APP_BUILD_LABEL, APP_VERSION_FALLBACK } from "../version.ts";
import { DiagnosticsCard } from "../ui/codex/DiagnosticsCard.tsx";
import { PlatformAccountCard } from "../ui/codex/PlatformAccountCard.tsx";

const TOP_INSET = StatusBar.currentHeight ?? 24;

export function SettingsScreen() {
  const colors = useCodexColors();
  const { settings, setMode, setFontScale, setSimplifiedShadows } = useTheme();

  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const appVersion = useAppStore((state) => state.appVersion);
  const versionCode = useAppStore((state) => state.deps.appVersionCode);
  const updateSupported = useAppStore((state) => state.updateSupported);
  const diagnostics = useAppStore((state) => state.deps.diagnostics);
  const overlay = useAppStore((state) => state.deps.platformOverlay);
  const platformAccount = useAppStore((state) => state.deps.platformAccount);
  const clipboard = useAppStore((state) => state.deps.pluginClipboard);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/* Top Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          gap: metrics.space.md,
        }}
      >
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>
          设置
        </Text>
      </View>

      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.lg, paddingBottom: 40 }}>
        {platformAccount && <PlatformAccountCard client={platformAccount} overlay={overlay} clipboard={clipboard} />}

        <View style={{ gap: metrics.space.sm }}>

          <Pressable accessibilityRole="button" accessibilityLabel="进入手机能力与授权" onPress={() => navigate({ name: "device_control" })} style={({ pressed }) => ({ padding: metrics.space.lg, borderRadius: 14, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", gap: metrics.space.md, opacity: pressed ? 0.75 : 1 })}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>手机能力与授权</Text>

            </View>
            <ChevronRightIcon size={14} color={colors.textTertiary} />
          </Pressable>
          <DeviceToolsCard />
        </View>

        {/*
          旧独立桥接构建的“按电脑保存新会话预设”偏好。托管版没有电脑配对绑定，
          会话由平台会话面板创建，这里不再渲染；源码保留给独立 bridge 构建。
        */}
        {!platformAccount && <AgentPresetSettings />}

        {/* Appearance Section */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            外观与显示
          </Text>
          <Card style={{ gap: metrics.space.md }}>
            <View style={{ gap: metrics.space.xs }}>
              <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>深色模式</Text>
              <NeuSegmented<ThemeMode>
                value={settings.mode}
                onChange={setMode}
                accessibilityLabel="深色模式选择"
                options={[
                  { value: "system", label: "跟随系统" },
                  { value: "light", label: "浅色" },
                  { value: "dark", label: "深色" },
                ]}
              />
            </View>

            <View style={{ gap: metrics.space.xs }}>
              <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>字号大小</Text>
              <NeuSegmented<FontScaleName>
                value={settings.fontScale}
                onChange={setFontScale}
                accessibilityLabel="字号选择"
                options={[
                  { value: "small", label: "小" },
                  { value: "standard", label: "标准" },
                  { value: "large", label: "大" },
                ]}
              />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: metrics.space.xs }}>
              <View style={{ gap: 2, flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>简化渲染</Text>
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>减少阴影与图层效果</Text>
              </View>
              <NeuSwitch
                value={settings.simplifiedShadows}
                onValueChange={setSimplifiedShadows}
                accessibilityLabel="简化渲染"
              />
            </View>
          </Card>


        </View>

        {/* About Section */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            关于
          </Text>
          <Card style={{ gap: 4 }}>
            <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>
              Cetus v{appVersion ?? APP_VERSION_FALLBACK}{versionCode !== undefined ? ` (${versionCode})` : ""}
            </Text>
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
              {APP_BUILD_LABEL ? `构建 ${APP_BUILD_LABEL}` : "DeepSeek Harness 原生移动端控制台"}
            </Text>
          </Card>

          {/*
            APK update (docs/shared/protocol.md §15). Hidden entirely when the build cannot
            self-update, rather than showing a button that always fails. The status
            line is the single place that explains WHY an update was refused
            (bad signature / expired / already newest), so a failed check never
            looks like a dead button.
          */}
          {updateSupported ? <AppUpdateCard /> : null}
          <DiagnosticsCard runtime={diagnostics} />
        </View>
      </ScrollView>

      {/*
        Toast host (the settings surface owns its chrome instead of using
        ScreenScaffold). Without this, every `showToast` this screen triggers —
        device-tool authorizations, folder grants, SAF picker cancellations —
        only writes store state and expires unseen, so a pressed button looks
        dead. Absolute-positioned and `pointerEvents="box-none"`, so it never
        intercepts scroll or taps.
      */}
      <ToastHost />
    </View>
  );
}
